from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics as fm
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.utils import simpleSplit
import os,math
os.chdir(Path(__file__).parent)
out=Path('../../../output/pdf/Sanjeevniii-Hackathon-Judge-QA.pdf')
for k,f in dict(R='segoeui',M='seguisb',B='segoeuib',X='seguibl',G='georgia',I='georgiai').items():
    fm.registerFont(TTFont(k,'C:/Windows/Fonts/'+f+'.ttf'))
W,H=A4
c=canvas.Canvas(str(out),pagesize=A4,pageCompression=1)
c.setTitle('Sanjeevniii | Hackathon judge Q&A')
c.setAuthor('Sanjeevniii • Hackathon preparation')
c.setSubject('84 questions and answers • Kanpur case KN-042 • Hinglish rehearsal guide')
ink='#291E28'; sub='#554E55'; gray='#70656A'; red='#AE1138'; teal='#006756'; mint='#E5F4F0'; pink='#FBE9ED'; line='#E1D9D6'; white='#FFFFFF'; warm='#FBF8F5'
L=39; R=W-L; A=R-L
def rect(x,y,w,h,col,r=0):
    c.setFillColor(HexColor(col));c.roundRect(x,H-y-h,w,h,r,stroke=0,fill=1)
def rule(y,x=L,x2=R,col=line,lw=.65):
    c.setStrokeColor(HexColor(col));c.setLineWidth(lw);c.line(x,H-y,x2,H-y)
def txt(x,y,s,f='R',z=11,col=ink,align='l'):
    w=fm.stringWidth(s,f,z)
    if align=='r':x-=w
    if align=='c':x-=w/2
    if x+w>W-12 or x<10: print('OUT',cur,s)
    c.setFillColor(HexColor(col));c.setFont(f,z);c.drawString(x,H-y,s)
    return w
def lines(s,f,z,w):
    return simpleSplit(s,f,z,w)
def para(x,y,s,w=A,f='R',z=11.6,lh=16,col=ink):
    for t in lines(s,f,z,w):
        txt(x,y,t,f,z,col);y+=lh
    return y
def link(p,x,y,w,h):
    c.linkRect('',f'p{p}',(x,H-y-h,x+w,H-y),relative=0,thickness=0)
def mark(p,s):
    global cur
    cur=p
    c.bookmarkPage(f'p{p}');c.addOutlineEntry('%02d   %s'%(p,s),f'p{p}')
def drop(x,y,size,fill):
    c.saveState();c.translate(x,H-y);c.scale(size/24,size/24)
    a=c.beginPath();a.moveTo(0,14);a.curveTo(-3,8,-10,1,-10,-5);a.curveTo(-10,-18,10,-18,10,-5);a.curveTo(10,1,3,8,0,14);a.close()
    c.setFillColor(HexColor(fill));c.drawPath(a,fill=1,stroke=0);c.restoreState()
def head(p,k,title,ref):
    mark(p,k);drop(L+7,32,14,red);txt(L+21,36,'Sanjeevniii','X',13,ink);txt(R,36,'HACKATHON    /    JUDGE Q&A','B',9,gray,'r')
    rule(51);txt(L,77,k.upper(),'B',10,red);txt(R,77,ref,'M',9.3,gray,'r')
    z=min(26,A*26/fm.stringWidth(title,'G',26))
    txt(L,112,title,'G',z)
def foot(p):
    rule(798)
    txt(L,818,'CONTENTS','B',8.7,red);link(1,L-4,802,62,24)
    txt(L+72,818,'/','R',9,gray);txt(L+87,818,'SOURCE NOTES','B',8.7,teal);link(18,L+84,802,86,24)
    txt(R,818,f'{p:02d}   /   18','B',9,sub,'r')
    c.showPage()
def label(x,y,s,cl=red):
    txt(x,y,s,'B',9.3,cl)
def note(y,h,k,s,fill=mint,cl=teal):
    rect(L,y,A,h,fill,7);label(L+15,y+22,k,cl)
    bottom=para(L+15,y+43,s,A-30,'M',11.2,15.5,ink)
    if bottom>y+h+3:print('NOTE',cur,bottom-y-h)
data=[]
for chunk in Path('qa.txt').read_text(encoding='utf8').strip().split('\n\n'):
    a=chunk.splitlines(); data.append((a[0].split('|'),list(zip(a[1::2],a[2::2]))))
mark(1,'Start here')
rect(0,0,W,244,ink)
drop(L+10,38,20,'#FF6482')
txt(L+29,43,'HACKATHON    /    JUDGE PREP','B',10,white)
txt(R,43,'KANPUR     •     KN-042','B',10,'#F7CFD6','r')
txt(L-2,110,'Sanjeevniii','X',50,white)
txt(L,151,'84 questions judges could ask','G',26,white)
txt(L,187,'70 core questions   /   14 tough follow-ups   /   Hinglish answers','M',12,'#FFCED8')
txt(L,219,'A rehearsal guide based on the eight-slide concept deck.','R',11,white)
label(L,274,'OPENING PITCH     /     30 SECONDS')
end=para(L,302,'“A family in Kanpur needs two units of B+ packed red cells. The nearest bank lists two, but confirms only one for this patient. Sanjeevniii shows exactly what is still needed. A second bank can confirm the balance, while a volunteer’s reply stays separate. We want to test whether this helps families get confirmation with fewer calls.”',A,'G',13.3,19.4)
print('pitch end',end)
rule(423)
label(L,448,'CHOOSE A SECTION     /     TAP A ROW TO JUMP')
toc=['Case walkthrough']+[d[0][0] for d in data]+['Stage rehearsal','Evidence & sources']
for i,k in enumerate(toc):
    col=i//9;row=i%9;x=L+col*268; y=475+row*27.6
    txt(x,y,f'{i+2:02d}','B',10,red);txt(x+29,y,k,'M',11.4,ink)
    rule(y+8,x,x+245);link(i+2,x,y-15,245,25)
note(729,78,'SHORT ON TIME?','Start with the case on page 2. Practise Q06, Q16, Q32, Q33 and Q61 aloud, then use the two-person drill on page 17. Bracketed numbers lead to the sources on page 18.')
c.showPage()
head(2,'Case walkthrough','Two listed. One confirmed.','SLIDES   03 / 04 / 06')
para(L,143,'KN-042  /  Kanpur  /  Two units of B+ packed red cells',A,'M',12.6,17,teal)
para(L,166,'Use these fictional values to explain the family and staff screens together.',A,'R',11.5,16,sub)
rect(L,188,A,32,ink,4)
xs=[L+13,L+171,L+273,L+392]
for i,s in enumerate(['CENTRE','DISTANCE','B+ LISTED','UPDATED']):
    txt(xs[i],208,s,'B',9.4,white)
for j,row in enumerate([['Arya Nagar','2.8 km','2 units','12 min ago'],['Kakadeo','4.1 km','3 units','6 hours ago']]):
    for i,s in enumerate(row):txt(xs[i],242+34*j,s,'M' if i==0 else 'R',11.7)
    rule(253+j*34)
label(L,318,'ONE REQUEST     /     WATCH THE CONFIRMED COUNT')
steps=[('0/2','Family opens the request','Two centres have listed stock. Neither has yet confirmed a quantity for this case.'),
('1/2','Arya Nagar confirms one unit','One unit is still needed. Search continues and nearby opted-in donors can receive an in-app appeal.'),
('1/2','The same confirmation arrives again','The transaction recognises the existing confirmation ID. Replaying it adds zero units.'),
('1/2','A donor volunteers','Staff receive a private reply. Screening and testing still have to happen. The confirmed count stays at one.'),
('2/2','A second bank confirms one unit','The remaining need is zero. Hospital staff close the case and the active appeal disappears.')]
for i,(count,h,b) in enumerate(steps):
    y=339+71*i
    rect(L,y,62,47,mint if i==4 else pink,6)
    txt(L+31,y+31,count,'X',19,teal if i==4 else red,'c')
    txt(L+80,y+13,h,'B',12.8)
    v=para(L+80,y+33,b,A-82,'R',11.35,15.4,sub)
    if v>y+70:print('step overflow',i)
note(697,85,'SAY THIS WHILE POINTING AT THE COUNT','“Do units list mein thi. Bank ne ek confirm ki. Donor ke haan kehne par bhi ek hi confirmed hai. Doosri unit tab count hogi jab bank staff usse isi request ke liye confirm kare.”')
foot(2)
for i,(meta,pairs) in enumerate(data):
    k,title,refs,aside=meta
    p=i+3
    head(p,k,title,'SLIDES   '+refs if '/' in refs else 'SLIDE   '+refs)
    rule(129)
    q,a=pairs[5]
    bw=A-32
    qa=lines(q,'B',12.3,bw);aa=lines(a,'R',11.25,bw)
    box=49+len(qa)*16+len(aa)*15.3
    by=783-box
    for step in range(16):
        z=11.75-step*.1;fz=z+1.05
        lh=z*1.355;qh=fz*1.28
        heights=[len(lines(q,'B',fz,A-42))*qh+len(lines(a,'R',z,A-42))*lh+4 for q,a in pairs[:5]]
        gap=(by-142-sum(heights))/5
        if gap>=13:break
    print(p,round(z,1),round(gap,1),int(by))
    y=142
    for j,(q,a) in enumerate(pairs[:5]):
        y0=y
        num=i*5+j+1
        txt(L,y+fz-1,f'{num:02d}','X',fz+.2,red)
        y=para(L+42,y+fz-1,q,A-42,'B',fz,qh,ink)
        y=para(L+42,y+4,a,A-42,'R',z,lh,sub)-fz+1
        assert abs((y-y0)-heights[j])<0.2
        if j<4:rule(y+gap*.47,L+42)
        for ref in range(1,12):
            if f'[{ref}' in q or f', {ref}]' in q:link(18,L+42,y0,A-42,qh+3);break
        y+=gap
    rect(L,by,A,box,mint,7)
    label(L+16,by+20,'FOLLOW-UP    /    '+aside.upper(),teal)
    yy=para(L+16,by+41,pairs[5][0],bw,'B',12.3,16)
    yy=para(L+16,yy+2,pairs[5][1],bw,'R',11.25,15.3,ink)
    if '[' in pairs[5][0]:link(18,L+12,by+23,bw,24)
    foot(p)
head(17,'Stage rehearsal','Rehearse the interruptions','TWO SPEAKERS   /   90 SECONDS')
para(L,142,'One teammate presents KN-042. The other interrupts at each point below. Answer in one breath, then return to the screen or slide.',A,'R',11.7,16,sub)
rows=[('00-15','“Why do I need another blood bank map?”','“Map centre dikhata hai. Hum batate hain ki do listed units mein se patient ke liye ek confirm hui.”'),
('15-30','“How do I know that one unit is real?”','“Demo fictional hai. Live use mein bank ko confirmation apne allocation record se match karni hogi.”'),
('30-45','“I pressed Confirm twice. What changed?”','“Same ID par count 1/2 hi rahega. Alag IDs ke liye bank ka allocation reference bhi check karenge.”'),
('45-60','“A donor just replied. Are we done?”','“Abhi bhi 1/2 hai. Sirf bank ki confirmation se count badhega.”'),
('60-75','“The second bank confirmed. What stops the alerts?”','“Ab 2/2 hai. Hospital case close karta hai aur active appeal hat jaati hai.”'),
('75-90','“How many calls have you saved?”','“Abhi result nahi hai. Kanpur pilot mein same cases par time, family calls aur unresolved requests compare karenge.”')]
for i,(t,q,a) in enumerate(rows):
    y=196+77*i
    txt(L,y,t+' s','B',10,red)
    txt(L+70,y,q,'B',12.2)
    last=para(L+70,y+19,a,A-70,'R',11.2,15,sub)
    if last>y+69:print('drill',i,last-y)
    if i<5:rule(y+59)
note(654,118,'IF THE LIVE DEMO FAILS','“Live sync abhi verify nahi ho raha. Main slide 3 par dono views aur slide 6 par expected count dikhaata hoon.” Use the sequence 0/2, 1/2, 1/2, 1/2, 2/2. Explain which action you expected to persist. Keep the walkthrough clearly labelled as a simulation.',pink,red)
foot(17)
head(18,'Evidence & sources','What each source supports','TAP A TITLE TO OPEN')
para(L,141,'The eight supplied slides define the project. These references support specific background claims and design choices. They do not verify a live deployment.',A,'R',11.35,16,sub)
fb='https://firebase.google.com/docs/firestore/'
refs=[
('Urs et al.  /  Transfusion Medicine, 2026  /  Section 4.1','Travel-time estimate of 88,521,598 people outside one hour by motor vehicle.','https://pmc.ncbi.nlm.nih.gov/articles/PMC13475281/'),
('Ministry of Health and Family Welfare  /  e-RaktKosh FAQ','Nearby centres, component selection and last-updated or live status.','https://www.eraktkosh.mohfw.gov.in/BLDAHIMS/bloodbank/eraktkoshfaq.cnt'),
('Press Information Bureau  /  eBloodServices, 25 June 2020','Historical IRCS NHQ request flow. Current service coverage is not assumed.','https://www.pib.gov.in/PressReleasePage.aspx?PRID=1634231'),
('World Health Organization  /  Testing of donated blood','Donor selection, screening of donations and blood group testing.','https://www.who.int/teams/health-product-policy-and-standards/standards-and-specifications/blood-product-standardization/quality-and-safety/donation-testing'),
('WHO  /  Safe Blood Transfusion Practice, Module 3','Compatibility testing and the role of pre-issue checks.','https://cdn-test-cms.who.int/media-tes/docs/default-source/blood-transfusion-safety/guidelines-and-principles-for-safe-blood-transfusion-practice-module-3-.pdf?download=true#page=51'),
('Firebase  /  Transactions and batched writes','Atomic writes, retries after concurrent edits and offline transaction failure.',fb+'manage-data/transactions'),
('Firebase  /  Conditions for Cloud Firestore Security Rules','Client access conditions and the server library exception.',fb+'security/rules-conditions'),
('Firebase  /  Geo queries','Geohash ranges and distance filtering for false positives.',fb+'solutions/geoqueries'),
('Firebase  /  Realtime updates','Snapshot listeners, local cache and updates from the server.',fb+'query-data/listen'),
('Firebase  /  Cloud Firestore billing','Read costs for listeners and queries. No project-specific cost estimate.',fb+'pricing'),
('MeitY  /  DPDP Act enforcement timeline','Phased commencement. Check the applicable date before handling real data.','https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf')]
for i,(h,b,u) in enumerate(refs):
    y=194+i*44.7
    txt(L,y,f'[{i+1}]','B',10.1,red)
    w=txt(L+34,y,h,'B',11.2,teal)
    c.linkURL(u,(L+30,H-y-4,L+38+w,H-y+13),relative=0,thickness=0)
    txt(L+34,y+16,b,'R',10.65,sub)
    if i<10:rule(y+27,L+34)
note(691,89,'HOW TO USE THE ANSWERS','Slides 1-3 introduce the need and fictional case. Slides 4-6 describe the workflow and design. Slides 7-8 cover alternatives and the proposed pilot. Extra safeguards and test plans in this guide are suggestions. Only claim features you can demonstrate.')
foot(18)
c.save()
print(out.resolve(),out.stat().st_size)
