// #123: draws the Members, invite, sign-in, accept and email screens with the pen.dev headless editor
// (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/123-members/build.mjs [members|invite-dialog|sign-in|accept-invite|emails|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { movePngs } from "../move-pngs.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Helpers shared by every execute call; each call has its own scope, so they are sent every time.
const PRELUDE = `
const A="agora:";
const V=k=>"$"+A+k, C=n=>V("color/"+n), S=n=>V("spacing/"+n), R=n=>V("radius/"+n);
const key=k=>k.split("/").map(s=>A+s).join("/");
const desc=d=>Object.fromEntries(Object.entries(d||{}).map(([k,v])=>[key(k),v]));
const fr=(p,name,o)=>Insert(p,{type:"frame",name,...o});
const tx=(p,name,content,size,weight,color,o)=>Insert(p,{type:"text",name,content,fontFamily:V("font/sans"),fontSize:size,fontWeight:weight,fill:C(color),...o});
const para=(p,name,content,size,color,o)=>tx(p,name,content,size,"400",color,{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5,...o});
const ic=(p,name,size,color,o)=>Insert(p,{type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color),...o});
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const lead=(v,icon)=>icon?{["button-"+v+"-leading"]:{enabled:true,icon,name:"Icon / Lucide / "+icon}}:{};
const btn=(p,v,label,o)=>{const{icon,...rest}=o||{};return ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label},...lead(v,icon)},rest)};
const word=(p,size,color)=>tx(p,"Wordmark","Agora",size,"400",color,{fontFamily:"Instrument Serif"});
const OT=(name,content,size,weight,color,o)=>({type:"text",name,content,fontFamily:V("font/sans"),fontSize:size,fontWeight:weight,fill:C(color),...o});
const OF=(name,o,children)=>({type:"frame",name,...o,children});
const OR=(name,id,d,o)=>({type:"ref",name,ref:A+id,descendants:desc(d),...o});
const OI=(name,size,color)=>({type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color)});
const abs=(root,id)=>{let r;Get(root,(n,c)=>{if(n.id===id){let x=0,y=0,k=c;while(k&&k.node.id!==root){x+=k.bounds.x;y+=k.bounds.y;k=k.parentCtx}r={x,y,w:c.bounds.width,h:c.bounds.height}}});return r};
`;

// Manage → Members: the sidebar of the Manage area and the two lists (people, pending invites).
const MEMBERS = `
const sidebar=p=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
word(s,38,"sidebar-foreground");
const nav=fr(s,"Areas",{gap:S(1)});
for(const[n,i,on]of[["Work","panels-top-left",0],["Library","library",0],["Manage","settings-2",1]]){
const b=fr(nav,n,on?{height:40,gap:S(2),padding:[0,S(3)],alignItems:"center",cornerRadius:R("lg"),fill:C("secondary")}:{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("lg")});
ic(b,i,20,on?"foreground":"sidebar-foreground");if(on)tx(b,"Label",n,13,"500","foreground")}
const ws=fr(s,"Workspace",{width:"fill_container",height:44,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),fill:C("sidebar-accent"),stroke:C("sidebar-border"),strokeWidth:1});
const m=fr(ws,"Mark",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md"),fill:C("secondary")});
tx(m,"Initials","AC",11,"500","foreground");tx(ws,"Name","Acme",13,"500","sidebar-foreground");
const g=fr(s,"Manage",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Manage",12,"400","sidebar-foreground",{opacity:0.64});
const it=fr(g,"Item / Members",{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),fill:C("sidebar-primary")});
ic(it,"users",20,"sidebar-primary-foreground");tx(it,"Name","Members",13,"500","sidebar-primary-foreground");
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:"AS"}});
tx(f,"Name","Ana Souza",13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const page=(p,cfg)=>{
const pg=fr(p,"Page",{x:0,y:0,width:1280,height:900,fill:C("background")});
sidebar(pg);
const main=fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(8),padding:[S(10),S(12)]});
const h=fr(main,"Header",{width:"fill_container",gap:S(6),alignItems:"end"});
const ht=fr(h,"Texts",{width:"fill_container",layout:"vertical",gap:S(1.5)});
tx(ht,"Title","Members",24,"600","foreground");
para(ht,"Description","People in Acme and the invites waiting for an answer.",14,"muted-foreground");
btn(h,"default","Invite people",{icon:"user-plus"});
const rows={};
const table=(title,cols,items,build)=>{
const sec=fr(main,title,{width:"fill_container",layout:"vertical",gap:S(3)});
const st=fr(sec,"Title",{gap:S(2),alignItems:"center"});
tx(st,"Label",title,14,"600","foreground");tx(st,"Count",String(items.length),14,"400","muted-foreground");
const t=fr(sec,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
const hr=fr(t,"Columns",{width:"fill_container",gap:S(4),padding:[S(2),S(3)]});
cols.forEach((c,i)=>i===3?fr(hr,"Actions",{width:32,height:1}):tx(hr,c,c,12,"500","muted-foreground",{textGrowth:"fixed-width",width:["fill_container",120,200][i]}));
for(const it of items)rows[it.key]=build(t,it)};
table("People",["Name","Role","Agents",""],cfg.people,(t,it)=>{const P="person-row-"+(it.key===cfg.active?"active":"default");
return ref(t,it.name,P,{[P+"-avatar/avatar-person-initials"]:{content:it.ini},[P+"-name"]:{content:it.name+(it.you?" (you)":"")},[P+"-detail"]:{content:it.email},[P+"-role-text"]:{content:it.role},[P+"-badge"]:{enabled:!!it.agents}},{width:"fill_container"})});
table("Pending invites",["Email","Role","Status",""],cfg.invites,(t,it)=>{const P="invite-row-"+(it.key===cfg.active?"active":"default");
const d={[P+"-name"]:{content:it.email},[P+"-detail"]:{content:it.detail}};
if(it.expired)d[P+"-badge"]={type:"ref",ref:A+"badge-destructive",name:"Badge",descendants:{[A+"badge-destructive-label"]:{content:"Expired"}}};
else d[P+"-badge/badge-secondary-label"]={content:it.status};
return ref(t,it.email,P,d,{width:"fill_container"})});
return rows};
const menu=(p,anchor,items)=>{const a=abs(p,anchor);
const m=fr(p,"Menu",{x:a.x+a.w-12-280,y:a.y+a.h-8,width:280,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){if(it==="-"){fr(m,"Separator",{width:"fill_container",height:1,fill:C("border")});continue}
const P="menu-item-"+(it.danger?"destructive":"default")+"-"+(it.hint?"disabled":"default");
ref(m,it.label,P,{[P+"-icon"]:{icon:it.icon,name:"Icon / Lucide / "+it.icon},[P+"-label"]:{content:it.label},[P+"-hint"]:{content:it.hint||""}},{width:"fill_container"})}
return m};
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:1280,height:900,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d,w,y)=>ref(p,"Dialog",id,d,{x:(1280-w)/2,y});
`;

const PEOPLE = [
  { key: "ana", name: "Ana Souza", ini: "AS", email: "ana@acme.com", role: "Owner", agents: 1, you: 1 },
  { key: "bruno", name: "Bruno Lima", ini: "BL", email: "bruno@acme.com", role: "Owner", agents: 1 },
  { key: "carla", name: "Carla Dias", ini: "CD", email: "carla@acme.com", role: "Member", agents: 1 },
  { key: "diego", name: "Diego Rocha", ini: "DR", email: "diego@acme.com", role: "Member" },
  { key: "elisa", name: "Elisa Prado", ini: "EP", email: "elisa@acme.com", role: "Member" },
];
const INVITES = [
  { key: "fabio", email: "fabio@acme.com", detail: "Invited by Ana Souza · 2 days ago", status: "Expires in 5 days" },
  { key: "gabriela", email: "gabriela@partner.com", detail: "Invited by Bruno Lima · 9 days ago", expired: 1 },
];
const members = (cfg = {}) => JSON.stringify({ people: PEOPLE, invites: INVITES, ...cfg });

const LAST_OWNER = "Acme needs at least one Owner. Make someone else an Owner first.";
const memberScreens = [
  ["Manage / Members / Owner view", `page(screen,${members()})`],
  [
    "Manage / Members / Member menu",
    `rows=page(screen,${members({ active: "diego" })});menu(screen,rows.diego,[{label:"Make owner",icon:"shield-plus"},{label:"Allow creating agents",icon:"bot"},"-",{label:"Remove from workspace",icon:"user-minus",danger:1}])`,
  ],
  [
    "Manage / Members / Menu of a member who creates agents",
    `rows=page(screen,${members({ active: "carla" })});menu(screen,rows.carla,[{label:"Make owner",icon:"shield-plus"},{label:"Stop allowing creating agents",icon:"bot-off"},"-",{label:"Remove from workspace",icon:"user-minus",danger:1}])`,
  ],
  [
    "Manage / Members / Owner menu",
    `rows=page(screen,${members({ active: "bruno" })});menu(screen,rows.bruno,[{label:"Change to member",icon:"shield-minus"},"-",{label:"Remove from workspace",icon:"user-minus",danger:1}])`,
  ],
  [
    "Manage / Members / Last Owner",
    `rows=page(screen,${members({
      active: "ana",
      people: PEOPLE.map((p) => (p.key === "bruno" ? { ...p, role: "Member", agents: 0 } : p)),
    })});menu(screen,rows.ana,[{label:"Change to member",icon:"shield-minus",hint:${JSON.stringify(LAST_OWNER)}},"-",{label:"Leave workspace",icon:"log-out",danger:1,hint:"You're the only Owner of Acme."}])`,
  ],
  [
    "Manage / Members / Invite menu",
    `rows=page(screen,${members({ active: "fabio" })});menu(screen,rows.fabio,[{label:"Resend invite",icon:"refresh-cw"},"-",{label:"Revoke invite",icon:"circle-x",danger:1}])`,
  ],
  [
    "Manage / Members / Invite resent",
    `page(screen,${members({
      invites: [
        INVITES[0],
        { ...INVITES[1], detail: "Sent again by Ana Souza · just now", status: "Expires in 7 days", expired: 0 },
      ],
    })})`,
  ],
  [
    "Manage / Members / Make owner",
    `page(screen,${members()});scrim(screen);dialog(screen,"dialog-form-small-default",{"dialog-form-small-default-title":{content:"Make Carla Dias an Owner?"},"dialog-form-small-default-description":{content:"Owners invite and remove people, decide who can create agents, and will see every Room in Acme."},"dialog-form-small-default-body":{enabled:false},"dialog-form-small-default-primary/button-default-label":{content:"Make owner"}},440,320)`,
  ],
  [
    "Manage / Members / Remove from workspace",
    `page(screen,${members()});scrim(screen);dialog(screen,"dialog-alert-small-default",{"dialog-alert-small-default-title":{content:"Remove Diego Rocha from Acme?"},"dialog-alert-small-default-description":{content:"Diego loses access to Acme and its Rooms right away and is signed out of it. You can invite Diego again later."},"dialog-alert-small-default-primary/button-destructive-label":{content:"Remove"}},440,320)`,
  ],
  [
    "Manage / Members / Change to member refused",
    `page(screen,${members()});scrim(screen);dialog(screen,"dialog-alert-small-submit-error",{"dialog-alert-small-submit-error-title":{content:"Change Bruno Lima to Member?"},"dialog-alert-small-submit-error-description":{content:"Bruno will no longer invite or remove people, or see every Room in Acme."},"dialog-alert-small-submit-error-note":{content:"Acme needs at least one Owner, and Bruno is the only one left."},"dialog-alert-small-submit-error-primary/button-destructive-label":{content:"Change to member"}},440,320)`,
  ],
  [
    "Manage / Members / Revoke invite",
    `page(screen,${members()});scrim(screen);dialog(screen,"dialog-alert-small-default",{"dialog-alert-small-default-title":{content:"Revoke the invite to fabio@acme.com?"},"dialog-alert-small-default-description":{content:"The link in the email stops working right away. You can invite this email again later."},"dialog-alert-small-default-primary/button-destructive-label":{content:"Revoke invite"}},440,320)`,
  ],
];

// The invite dialog: Overlay / Dialog, Kind=Form, Size=Medium, with the email field in the body slot.
const INVITE = `
const chip=(state,email)=>OR(email,"email-chip-"+state,{["email-chip-"+state+"-label"]:{content:email}});
const line=(color,icon,content)=>OF("Message",{width:"fill_container",gap:S(2)},[OI(icon,14,color),OT("Text",content,12,"400",color,{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})]);
const invite=(state,cfg)=>{
const P="dialog-form-medium-"+state;
const primary=P+"-primary/button-default"+(state==="submitting"?"-loading":"")+"-label";
const d={[P+"-title"]:{content:"Invite people"},[P+"-description"]:{content:"They get an email with a link to join Acme. The link expires in 7 days."},[primary]:{content:cfg.primary}};
if(cfg.note)d[P+"-note"]={content:cfg.note};
const dlg=dialog(screen,P,d,560,200);
const rows=(cfg.chips||[]).map(r=>OF("Row",{gap:S(1.5),alignItems:"center"},r.map(([s,e])=>chip(s,e))));
const content=rows.length?rows:[OT("Placeholder","name@company.com, another@company.com",14,"400","muted-foreground")];
const field=OF("Field",{width:"fill_container",layout:"vertical",gap:S(1.5)},[
OT("Label","Emails",13,"500","foreground"),
OF("Input",{width:"fill_container",layout:"vertical",gap:S(1.5),padding:S(2),cornerRadius:R("md"),fill:C("background"),stroke:C(cfg.error?"destructive":"ring"),strokeWidth:cfg.error?1:2},content),
...(cfg.lines||[["muted-foreground","info","Separate emails with commas or spaces."]]).map(l=>line(...l))]);
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[field,
OT("Role","Everyone joins as a Member. You can make someone an Owner here later.",13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})]))};
`;
const THREE = [
  [
    ["default", "helena@acme.com"],
    ["default", "igor@acme.com"],
    ["default", "julia@acme.com"],
  ],
];
const RESENT = [
  [
    ["default", "helena@acme.com"],
    ["resend", "fabio@acme.com"],
    ["default", "julia@acme.com"],
  ],
];
const backdrop = `page(screen,${members()});scrim(screen);`;
const inviteScreens = [
  ["Manage / Members / Invite people · Empty", `${backdrop}invite("default",{primary:"Send invites"})`],
  [
    "Manage / Members / Invite people · Emails added",
    `${backdrop}invite("default",${JSON.stringify({ primary: "Send 3 invites", chips: THREE })})`,
  ],
  [
    "Manage / Members / Invite people · Already in the workspace and pending",
    `${backdrop}invite("submit-error",${JSON.stringify({
      primary: "Send 2 invites",
      note: "Remove 2 emails to send the invites.",
      error: 1,
      chips: [
        [
          ["default", "helena@acme.com"],
          ["error", "bruno@acme.com"],
          ["resend", "fabio@acme.com"],
        ],
        [["error", "igor@acme"]],
      ],
      lines: [
        ["destructive", "circle-alert", "bruno@acme.com is already in Acme."],
        ["destructive", "circle-alert", "igor@acme isn't a full email address."],
        [
          "accent-foreground",
          "refresh-cw",
          "fabio@acme.com already has a pending invite. It will be sent again with a new link.",
        ],
      ],
    })})`,
  ],
  [
    "Manage / Members / Invite people · Sending",
    `${backdrop}invite("submitting",${JSON.stringify({ primary: "Sending…", note: "Sending 3 invites…", chips: RESENT })})`,
  ],
  [
    "Manage / Members / Invite people · Not sent",
    `${backdrop}invite("submit-error",${JSON.stringify({
      primary: "Send 3 invites",
      note: "The invites weren't sent. Check your connection and try again.",
      chips: RESENT,
    })})`,
  ],
];

// Sign-in and accept: the centered column of the SignIn screen (apps/web/src/screens/SignIn.tsx).
const AUTH = `
const column=(w)=>fr(screen,"Column",{width:w,layout:"vertical",gap:S(8),alignItems:"center"});
const brand=p=>{const h=fr(p,"Header",{layout:"vertical",gap:S(2),alignItems:"center"});word(h,48,"foreground");tx(h,"Tagline","People and agents working together.",14,"400","muted-foreground")};
const result=(p,icon,title,body)=>{const r=fr(p,"Result",{width:"fill_container",layout:"vertical",gap:S(3),alignItems:"center"});
const b=fr(r,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("full"),fill:C(icon[1]||"muted")});ic(b,icon[0],24,icon[2]||"muted-foreground");
tx(r,"Title",title,22,"600","foreground");para(r,"Body",body,14,"muted-foreground",{textAlign:"center"});return r};
const group=p=>fr(p,"Actions",{width:"fill_container",layout:"vertical",gap:S(3)});
const field=(p,state,value,message)=>{const P="form-field-"+state;return ref(p,"Email",P,{[P+"-label"]:{content:"Email"},[P+"-value"]:{content:value||"name@company.com",fill:C(value?"foreground":"muted-foreground")},[P+"-message"]:message?{content:message}:{enabled:false}},{width:"fill_container"})};
const signIn=(cfg)=>{const c=column(384);brand(c);
if(cfg.notice)ref(c,"Invite context","notice-info",{"notice-info-text":{content:cfg.notice}},{width:"fill_container"});
const g=group(c);btn(g,"outline","Continue with Google",{width:"fill_container"});btn(g,"outline","Continue with Microsoft",{width:"fill_container"});
const dv=fr(c,"Divider",{width:"fill_container",gap:S(3),alignItems:"center"});fr(dv,"Line",{width:"fill_container",height:1,fill:C("border")});tx(dv,"Or","or",12,"400","muted-foreground");fr(dv,"Line",{width:"fill_container",height:1,fill:C("border")});
const e=group(c);field(e,cfg.field||"default",cfg.value,cfg.message);
btn(e,cfg.sending?"default-loading":"default",cfg.sending?"Sending link…":"Email me a sign-in link",{width:"fill_container",icon:cfg.sending?undefined:"mail"})};
`;
const signInScreens = [
  ["Auth / Sign in / Default", `signIn({})`],
  [
    "Auth / Sign in / From an invite",
    `signIn({notice:"Ana Souza invited you to join Acme. Sign in with joao@acme.com to accept."})`,
  ],
  [
    "Auth / Sign in / Email not valid",
    `signIn({field:"error",value:"joao@acme",message:"Enter a full email address, like name@company.com."})`,
  ],
  ["Auth / Sign in / Sending link", `signIn({field:"default",value:"joao@acme.com",sending:1})`],
  [
    "Auth / Sign in / Check your email",
    `const c=column(384);brand(c);result(c,["mail-check","accent","accent-foreground"],"Check your email","We sent a sign-in link to joao@acme.com. It works once and expires in 5 minutes.");
const g=group(c);btn(g,"outline","Use a different email",{width:"fill_container"});
const r=fr(c,"Resend",{gap:S(1),alignItems:"center"});tx(r,"Text","Didn't get it? Check your spam folder, or",13,"400","muted-foreground");btn(r,"ghost","resend the link")`,
  ],
  [
    "Auth / Sign in / Link expired",
    `const c=column(384);brand(c);result(c,["hourglass"],"This sign-in link has expired","Sign-in links work once and expire after 5 minutes. Get a new one to continue.");
const g=group(c);field(g,"default","joao@acme.com");btn(g,"default","Email me a new link",{width:"fill_container",icon:"mail"});btn(g,"ghost","Back to sign in",{width:"fill_container"})`,
  ],
];

const ACCEPT = `
const invited=(cfg)=>{const c=column(400);
const head=fr(c,"Invite",{width:"fill_container",layout:"vertical",gap:S(3),alignItems:"center"});
const m=fr(head,"Workspace mark",{width:56,height:56,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("secondary")});tx(m,"Initials","AC",20,"600","foreground");
tx(head,"Invited by","Ana Souza invited you to join",14,"400","muted-foreground");tx(head,"Workspace","Acme",28,"600","foreground");
const d=fr(c,"Details",{width:"fill_container",layout:"vertical",gap:S(3),padding:S(4),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const[k,v]of[["You'll join as","Member"],["Signed in as","joao@acme.com"]]){const r=fr(d,k,{width:"fill_container",gap:S(4)});tx(r,"Key",k,13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container"});tx(r,"Value",v,13,"500","foreground")}
if(cfg.error)ref(c,"Error","notice-error",{"notice-error-text":{content:cfg.error}},{width:"fill_container"});
const g=group(c);btn(g,cfg.joining?"default-loading":"default",cfg.joining?"Joining…":"Join workspace",{width:"fill_container"});
para(g,"Note","You're not part of Acme until you join.",12,"muted-foreground",{textAlign:"center"});
const n=fr(c,"Not you",{gap:S(1),alignItems:"center"});tx(n,"Text","Not joao@acme.com?",13,"400","muted-foreground");btn(n,"ghost","Sign out")};
const refused=(icon,title,body,actions)=>{const c=column(400);brand(c);result(c,[icon],title,body);const g=group(c);for(const[v,l]of actions)btn(g,v,l,{width:"fill_container"})};
`;
const acceptScreens = [
  ["Auth / Accept invite / Default", `invited({})`],
  ["Auth / Accept invite / Joining", `invited({joining:1})`],
  ["Auth / Accept invite / Join failed", `invited({error:"Couldn't join Acme. Check your connection and try again."})`],
  [
    "Auth / Accept invite / Invalid",
    `refused("link-2-off","This invite link isn't valid","The link may be incomplete. Open it again from the email, or ask the person who invited you for a new invite.",[["outline","Go to Agora"]])`,
  ],
  [
    "Auth / Accept invite / Expired",
    `refused("hourglass","This invite has expired","Invites last 7 days. Ask Ana Souza to send you a new one.",[["outline","Go to Agora"]])`,
  ],
  [
    "Auth / Accept invite / Revoked",
    `refused("ban","This invite was withdrawn","The invite to Acme is no longer valid. If you still need to join, ask an Owner of Acme to invite you again.",[["outline","Go to Agora"]])`,
  ],
  [
    "Auth / Accept invite / Already used",
    `refused("circle-check","This invite was already used","Each invite works once. If you joined Acme, open it from Agora.",[["default","Open Agora"]])`,
  ],
  [
    "Auth / Accept invite / Different email",
    `refused("user-x","This invite is for joao@acme.com","You're signed in as joao.silva@gmail.com. Sign in with joao@acme.com to join Acme.",[["default","Sign in with another account"]])`,
  ],
  [
    "Auth / Accept invite / Email not confirmed",
    `refused("mail-question-mark","Confirm your email to join","Your Microsoft account didn't confirm joao@acme.com. Sign in with an email link to confirm it, then join Acme.",[["default","Email me a sign-in link"],["ghost","Sign out"]])`,
  ],
];

// Emails: only content and layout (the provider and the HTML come with #134).
const EMAIL = `
const email=(cfg)=>{
const meta=fr(screen,"Inbox",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(meta,"Subject","Subject: "+cfg.subject,14,"600","foreground");tx(meta,"Preview","Preview: "+cfg.preview,12,"400","muted-foreground");
const card=fr(screen,"Message",{width:"fill_container",layout:"vertical",gap:S(5),padding:S(8),cornerRadius:R("lg"),fill:C("background"),stroke:C("border"),strokeWidth:1});
word(card,32,"foreground");tx(card,"Title",cfg.title,20,"600","foreground");
for(const b of cfg.body)para(card,"Body",b,14,"foreground");
btn(card,"default",cfg.action);
const l=fr(card,"Fallback link",{width:"fill_container",layout:"vertical",gap:S(1)});
para(l,"Text","Or paste this link into your browser:",12,"muted-foreground");para(l,"Link",cfg.link,12,"primary");
fr(card,"Separator",{width:"fill_container",height:1,fill:C("border")});
para(card,"Footer",cfg.footer,12,"muted-foreground")};
`;
const emailScreens = [
  [
    "Email / Invite",
    `email(${JSON.stringify({
      subject: "Ana Souza invited you to Acme on Agora",
      preview: "Join Acme on Agora. The invite expires in 7 days.",
      title: "Ana Souza invited you to Acme",
      body: [
        "Ana Souza (ana@acme.com) invited you to join Acme on Agora, where people and agents work together in Rooms.",
        "You'll sign in with Google, Microsoft or an email link, and then confirm that you want to join.",
      ],
      action: "Join Acme",
      link: "<invite link>",
      footer:
        "This invite was sent to joao@acme.com and expires on October 22, 7 days after it was sent. If you weren't expecting it, ignore this email: nothing happens until you join.",
    })})`,
  ],
  [
    "Email / Sign-in link",
    `email(${JSON.stringify({
      subject: "Your Agora sign-in link",
      preview: "The link works once and expires in 5 minutes.",
      title: "Sign in to Agora",
      body: ["Use the button below to sign in as joao@acme.com. The link works once and expires in 5 minutes."],
      action: "Sign in to Agora",
      link: "<sign-in link>",
      footer: "If you didn't ask to sign in, ignore this email. No one can sign in without this link.",
    })})`,
  ],
];

const SCREEN = {
  page: { width: 1280, height: 900, layout: "none" },
  auth: { width: 1280, height: 800, layout: "vertical", justifyContent: "center", alignItems: "center" },
  email: {
    width: 680,
    layout: "vertical",
    gap: "$agora:spacing/4",
    padding: "$agora:spacing/10",
    fill: "$agora:color/muted",
  },
};
const FILES = {
  members: { prelude: MEMBERS, screen: SCREEN.page, screens: memberScreens },
  "invite-dialog": { prelude: MEMBERS + INVITE, screen: SCREEN.page, screens: inviteScreens },
  "sign-in": { prelude: AUTH, screen: SCREEN.auth, screens: signInScreens },
  "accept-invite": { prelude: AUTH + ACCEPT, screen: SCREEN.auth, screens: acceptScreens },
  emails: { prelude: EMAIL, screen: SCREEN.email, screens: emailScreens },
};

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function build(file) {
  const { prelude, screen, screens } = FILES[file];
  const pen = join(here, `${file}.pen`);
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const exportDir = mkdtempSync(join(tmpdir(), `pen-${file}-`));
  const gap = 160;
  const commands = screens.map(([name, body], i) => {
    const position = {
      x: (i % 4) * ((screen.width ?? 1280) + gap),
      y: Math.floor(i / 4) * ((screen.height ?? 1400) + gap),
    };
    const frame = { type: "frame", name, ...position, clip: true, fill: "$agora:color/background", ...screen };
    const input = `${PRELUDE}${prelude}screen=Insert(document,${JSON.stringify(frame)});\n${body}`;
    return `execute(${JSON.stringify({ description: name, input })})`;
  });
  // Lists what sticks out of its parent, leaving out nodes the components turn off (they report as clipped).
  const finish = `ids=Get((n,c)=>{c.skipChildren();return n.id.includes(":")?undefined:n.id});ids.forEach(i=>Get(i,(n,c)=>c.problems&&n.enabled!==false&&c.parentCtx&&Print("problem",n.name,"|",c.parentCtx.node.name,"|",c.problems)));Export(ids,"png",${JSON.stringify(exportDir)},{scale:1})`;
  commands.push(`execute(${JSON.stringify({ description: "Export", input: finish })})`, "save()", "exit()");
  const run = spawnSync("pen", ["interactive", "-i", pen, "-o", pen], {
    input: `${commands.join("\n")}\n`,
    encoding: "utf8",
  });
  const output = `${run.stdout}${run.stderr}`;
  writeFileSync(join(here, "logs", `${file}.txt`), stripVTControlCharacters(output));
  if (run.status !== 0 || /Failure during operation execution|\[ERROR\]/.test(output)) {
    throw new Error(`${file}: pen failed, see logs/${file}.txt`);
  }
  const doc = JSON.parse(readFileSync(pen, "utf8"));
  // The screens drawn, not the PNGs in exportDir: pen.dev can exit 0 with some of them missing (#224).
  const ids = new Map(doc.children.map((n) => [n.name, n.id]));
  movePngs(
    exportDir,
    join(here, "png"),
    screens.map(([name]) => [`${ids.get(name)}.png`, `${slug(name)}.png`]),
  );
  const problems = output.split("\n").filter((l) => l.includes("problem "));
  process.stdout.write(`${file}.pen: ${screens.length} screens${problems.length ? `\n${problems.join("\n")}` : ""}\n`);
}

// People, overlay and feedback components of the library, one PNG each, so they can be reviewed on their own.
const NEW_COMPONENTS =
  /^(People|Overlay|Feedback) \/|^Controls \/ (Badge|Email chip|Form field)|Variant=Destructive|State=Loading|Variant=Ghost, Size=Icon/;
function components() {
  const lib = join(here, "../spike-pen/agora.lib.pen");
  const ids = JSON.parse(readFileSync(lib, "utf8"))
    .children.filter((n) => NEW_COMPONENTS.test(n.name))
    .map((n) => n.id);
  const exportDir = mkdtempSync(join(tmpdir(), "pen-components-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:1})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`components: export failed\n${run.stdout}`);
  }
  // pen.dev names each PNG after its node id, as the versioned ones are named.
  movePngs(
    exportDir,
    join(here, "png/components"),
    ids.map((id) => [`${id}.png`, `${id}.png`]),
    { replace: true },
  );
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target);
}
