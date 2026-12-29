// Merge only edits since this device's last acknowledged snapshot.
const ProgressSync = (() => {
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function unpack(row) {
    const { _notes: notes = {}, ...tracker } = row.tracker || {};
    return { tracker, notes, learnt: row.learnt || {}, theme: row.theme };
  }
  function merge(base, local, remote) {
    const result = structuredClone(remote);
    function apply(before = {}, after = {}, target, notes = false) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (same(before[key], after[key])) continue;
        if (notes && target[key] && !same(target[key], before[key]) &&
            !same(target[key], after[key])) {
          // Keep the other editor's version in the subject notebook.
          const other = target[key];
          const copy = 'conflict:' + key + ':' + (other.updatedAt || 'original');
          target[copy] = {...other, title: 'Recovered copy · ' + other.title};
        }
        if (after[key] === undefined) delete target[key];
        else target[key] = after[key];
      }
    }
    for (const id of new Set([...Object.keys(base.tracker), ...Object.keys(local.tracker)])) {
      for (const field of ['cut', 'hl']) {
        const before = base.tracker[id]?.[field] || {};
        const after = local.tracker[id]?.[field] || {};
        if (same(before, after)) continue;
        const unit = result.tracker[id] ||= {cut:{}, hl:{}};
        apply(before, after, unit[field] ||= {});
      }
    }
    apply(base.learnt, local.learnt, result.learnt);
    apply(base.notes, local.notes, result.notes, true);
    if (base.theme !== local.theme) result.theme = local.theme;
    return result;
  }

  async function save(client, user, base, local, guest, active) {
    const table = () => client.from('user_progress');
    const columns = 'tracker,learnt,theme,updated_at';
    for (let attempt = 0; attempt < 3 && active(); attempt++) {
      const {data: row, error} = await table().select(columns)
        .eq('user_id', user.id).abortSignal(AbortSignal.timeout(12000)).maybeSingle();
      if (error) throw error;
      if (!active()) return;
      const remote = row ? unpack(row) : guest;
      const next = merge(base, local, remote);
      const patch = {};
      if (!row || !same(next.tracker, remote.tracker) || !same(next.notes, remote.notes))
        patch.tracker = {...next.tracker, _notes: next.notes};
      if (!row || !same(next.learnt, remote.learnt)) patch.learnt = next.learnt;
      if (!row || next.theme !== remote.theme) patch.theme = next.theme;
      if (!Object.keys(patch).length) return row;
      // The existing database trigger changes updated_at on every write.
      const query = row
        ? table().update(patch).eq('user_id', user.id).eq('updated_at', row.updated_at)
        : table().insert({...patch, user_id: user.id, display_name: user.displayName});
      const saved = await query.select(columns).abortSignal(AbortSignal.timeout(12000)).maybeSingle();
      if (saved.error && (row || saved.error.code !== '23505')) throw saved.error;
      if (saved.data) return saved.data;
      // Concurrent insert or update. Read again before retrying this edit.
    }
    throw new Error('Progress changed during sync');
  }
  return {merge, unpack, save, same};
})();
if (typeof module !== 'undefined') module.exports = ProgressSync;
