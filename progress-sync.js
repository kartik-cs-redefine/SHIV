// Merge only edits since this device's last acknowledged snapshot.
const ProgressSync = (() => {
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function unpack(row) {
    const { _notes: notes = {}, _todos: todos = {}, _coding: coding = {}, _alerts: alerts = {}, ...tracker } = row.tracker || {};
    return { tracker, notes, todos, coding, alerts, learnt: row.learnt || {}, theme: row.theme };
  }
  function merge(base, local, remote, inPlace = false) {
    const result = inPlace ? remote : structuredClone(remote);
    function apply(before = {}, after = {}, target, notes = false) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (same(before[key], after[key])) continue;
        if (notes && target[key] && !same(target[key], before[key]) &&
            !same(target[key], after[key])) {
          // Keep the other editor's version in the subject notebook.
          const other = target[key];
          const copy = 'conflict:' + key + ':' + (other.updatedAt || 'original');
          target[copy] = {...other, title: 'Recovered copy · ' + (other.title || 'Study Note')};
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
    // Merge independent edits to the same task (e.g. rename on laptop, tick on phone).
    result.todos ||= {};
    const old = base.todos || {}, edited = local.todos || {};
    for (const id of new Set([...Object.keys(old), ...Object.keys(edited)])) {
      if (same(old[id], edited[id])) continue;
      if (!edited[id]) delete result.todos[id];
      else if (!old[id]) result.todos[id] = {...edited[id]};
      else if (result.todos[id]) apply(old[id], edited[id], result.todos[id]);
    }
    result.coding ||= {};
    apply(base.coding, local.coding, result.coding);
    result.alerts ||= {};
    apply(base.alerts, local.alerts, result.alerts);
    if (base.theme !== local.theme) result.theme = local.theme;
    return result;
  }

  // Store only changed fields. An absent key on the right represents deletion.
  function change(before, after) {
    const blank = () => ({tracker:{}, learnt:{}, notes:{}, todos:{}, coding:{}, alerts:{}});
    const base = blank(), local = blank();
    for (const field of ["tracker", "learnt", "notes", "todos", "coding", "alerts"]) {
      const left = before[field] || {}, right = after[field] || {};
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (same(left[key], right[key])) continue;
        if (key in left) base[field][key] = left[key];
        if (key in right) local[field][key] = right[key];
      }
    }
    if (before.theme !== after.theme) {
      base.theme = before.theme;
      local.theme = after.theme;
    }
    return {base, local};
  }

  function replay(remote, edits) {
    const result = structuredClone(remote);
    for (const {base, local} of edits) merge(base, local, result, true);
    return result;
  }

  async function save(client, user, base, local, guest, active, edits = []) {
    const table = () => client.from('user_progress');
    const columns = 'tracker,learnt,theme,updated_at';
    for (let attempt = 0; attempt < 3 && active(); attempt++) {
      const {data: row, error} = await table().select(columns)
        .eq('user_id', user.id).abortSignal(AbortSignal.timeout(12000)).maybeSingle();
      if (error) throw error;
      if (!active()) return;
      const remote = row ? unpack(row) : (guest ?? base);
      const next = replay(remote, [{base, local}, ...edits]);
      const patch = {};
      if (!row || !same(next.tracker, remote.tracker) || !same(next.notes, remote.notes)
          || !same(next.todos, remote.todos || {}) || !same(next.coding, remote.coding || {})
          || !same(next.alerts, remote.alerts || {}))
        patch.tracker = {...next.tracker, _notes: next.notes, _todos: next.todos, _coding: next.coding, _alerts: next.alerts};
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
  return {merge, unpack, save, same, change, replay};
})();
if (typeof module !== 'undefined') module.exports = ProgressSync;
