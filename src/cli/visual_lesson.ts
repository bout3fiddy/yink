// What an agent is told of visuals, by a host's primer and by whiteboard-directives alike.

import { visual_icon_names } from '../shared/visual_icon_names'

// A visual composed in an answer, drawn in the chat from the parts of client/visual_catalog.ts.
// visual_lesson.test.ts reads the example with the chat's own reader.
export const visual_example =
  '{"root":"a","state":{"by":"Cost"},"elements":{"a":{"type":"Column","children":["b","c","d"]},' +
  '"b":{"type":"Choice","props":{"label":"Show","value":{"$bindState":"/by"},' +
  '"options":["Cost","Route"]}},"c":{"type":"Chart","visible":{"$state":"/by","eq":"Cost"},' +
  '"props":{"title":"Cost a day","form":"columns","unit":"usd","x":["Mon","Tue"],' +
  '"series":[{"name":"Runs","values":[4,7]}]}},"d":{"type":"Drawing",' +
  '"visible":{"$state":"/by","eq":"Route"},"props":{"alt":"A leads to B","width":360,' +
  '"height":60,"marks":[{"kind":"box","x":2,"y":10,"w":80,"h":40,"label":"A"},' +
  '{"kind":"line","points":[[84,30],[156,30]],"arrow":true},' +
  '{"kind":"circle","x":180,"y":30,"r":20,"label":"B","fill":"green"}]}}}}'

const instructions_first = [
  'Where seeing beats reading (numbers compared, change over time,',
  'a route, a mechanism, a shape), put one ```visual block of JSON among your words. Words alone',
  'for the rest. Say the point in words first; the visual shows it, never repeats it. Real',
  'numbers only. The parts, ? optional:',
  'Column, Row {title?,note?} hold children (Row wraps on a phone); only these two do.',
  'Words {text,quiet?} | Number {value,label,note?,tone?} | Meter {label,value,max?,said?,tone?}',
  'Steps {items:[{label,note?,state?:done|now|next|failed}]} | Table {head:[],rows:[[]]}',
  'Chart {form:line|columns|scatter,x:[],series:[{name,values:[],tone?}],title?,note?,',
  'unit?:count|percent|usd,x_label?,y_label?}: a value for each x, null where not measured (line).',
  'Drawing {alt,width,height,marks:[],title?,note?}: draw anything, 360 wide, y down. Marks:',
  'line {points:[[x,y]],arrow?,curve?,dashed?,tone?}, area {points,curve?,fill?},',
  'box {x,y,w,h,label?,fill?,tone?,dashed?}, circle {x,y,r,label?,fill?,tone?,dashed?},',
  'text {x,y,text,align?:start|middle|end,strong?,tone?}. A letter is about 7 wide, a line 18',
  'high, and words never wrap or shrink: size boxes to them and keep words off lines.',
  'Choice {label,value:{"$bindState":"/key"},options:[]} turns parts with "visible"; it tells you',
  'nothing. tone and fill: ink quiet green blue amber rose (rose is trouble only). At most 64',
  'parts, 8 deep, each placed once. One that does not read shows as code. Example:',
  visual_example,
]

// The same, once visuals are built of smaller parts and can ask (`chat_builds`): what an agent
// shows is then its own to design, and the questions it has are parts of what it built.
export const build_example =
  '{"root":"a","state":{"plan":"","nights":3},"elements":{"a":{"type":"Box",' +
  '"props":{"gap":"large"},"children":["b","e","f","g"]},"b":{"type":"Grid",' +
  '"props":{"columns":2},"children":["c","d"]},' +
  '"c":{"type":"Option","props":{"bind":"/plan","value":"Coast"},"children":["c1","c2"]},' +
  '"c1":{"type":"Text","props":{"text":"Coast","role":"title"}},' +
  '"c2":{"type":"Text","props":{"text":"$90 a night, by train","role":"small","tone":"quiet"}},' +
  '"d":{"type":"Option","props":{"bind":"/plan","value":"Hills"},"children":["d1"]},' +
  '"d1":{"type":"Text","props":{"text":"Hills","role":"title"}},' +
  '"e":{"type":"Slider","props":{"label":"Nights","bind":"/nights","min":1,"max":7}},' +
  '"f":{"type":"Number","props":{"label":"Total","value":"$${/nights * 90}"}},' +
  '"g":{"type":"Send","props":{"ask":"Which trip shall I book?",' +
  '"says":"${/plan}, ${/nights} nights"}}}}'

const instructions_build = [
  'Build what you show. Whatever is clearer seen, compared, tried or chosen than read, make as',
  'a ```visual block of JSON (json-render) where it belongs in your answer, as many as it needs,',
  'and design it for this question: do not settle for a table. A short answer stays words. Say',
  'the point in a line of words first; never say it all again in words. Real numbers only.',
  'It is {root,state?,elements:{key:{type,props,children?,visible?}}}. Write parents before their',
  'children: it is drawn as you write. Yink gives it its look. ? is optional. Parts that hold',
  'children: Box {direction?:down|across,gap?:none|small|medium|large,align?:start|center|end|',
  'spread,ground?:well|TONE,grow?,title?,note?}, Grid {columns:1-4,gap?,title?,note?} (folds on a',
  'phone), Column, Row {title?,note?}, Option.',
  'To see: Text {text,role?:title|heading|body|small|figure|code,tone?,align?} | Number',
  '{value,label,note?,tone?} | Meter {label,value,max?,said?,tone?} | Steps {items:[{label,note?,',
  'state?:done|now|next|failed}]} | Table {head:[],rows:[[]]} | Icon {name,tone?} | Rule {} |',
  'Picture {hash,alt,of?} (one on this board) | Words {text,quiet?} | Chart {form:line|columns|',
  'scatter,x:[],series:[{name,values:[],tone?}],title?,note?,unit?:count|percent|usd,x_label?,',
  'y_label?}: a value for each x, null where not measured | Drawing {alt,width,height,marks:[],',
  'title?,note?,of?}: draw anything, 360 wide (170 inside half a Grid), y down. Marks: line',
  '{points:[[x,y]],arrow?,curve?,dashed?,tone?}, area {points,curve?,fill?}, box',
  '{x,y,w,h,label?,fill?,tone?,dashed?}, circle {x,y,r,label?,fill?,tone?,dashed?},',
  'text {x,y,text,align?:start|middle|end,strong?,tone?}, each with its "kind". A',
  'letter is about 7 wide, a line 18 high; words never wrap or',
  'shrink: size boxes to them, keep words off lines. TONE: ink quiet green blue amber rose (rose',
  `is trouble only). Icons: ${visual_icon_names.join(' ')}.`,
  'To set, each keeping its value at bind:"/place" in state: Option {bind,value,label?} around any',
  'drawing or words, tapped to choose it (start the place as [] to choose several) | Choice',
  '{label,bind,options:[]} | Slider {label,bind,min,max,step?,said?} | Check {label,bind,note?} |',
  'Field {label,bind,hint?,lines?,number?,optional?} | Button {label,set:{"/place":value},icon?,',
  'quiet?}. Button {label,of:"shape:a"} goes to shapes on the canvas instead: add one, worded for',
  'what is there ("See the new plan"), when you drew what they should see and no link leads to it.',
  'Live: "${/nights * 90}" in any words, {"$calc":"/nights * 90"} for any number, even in',
  'a Chart or a Drawing: + - * / % ( ) round(x,2) floor ceil min max abs sqrt sin cos. Show a part',
  'while "visible":{"$state":"/plan","eq":"Coast"} (or neq, gt, lt; a list is all of them).',
  'To ask: put your question in the visual, not in words or a list under it. Ask {ask} is a yes or',
  'no. Send {ask,says,label?} answers with what they set: says is their reply in their words, as',
  '"${/plan}, ${/nights} nights"; they see it, press, and it comes to you as their message: the',
  'ask, then what it says. It names by itself what is still to be set: put it last, under what it',
  'answers, never in a Grid. Nothing else tells you anything. One press answers the whole visual,',
  'so several questions are several controls and one Send. One yes or no may stand alone: a visual',
  'whose root is an Ask. No answer is no yes. Bring what you speak of: they often read far from',
  'the canvas, on a phone. Where an answer or a question rests on something drawn on a board, show',
  'that piece in the answer, only as much as it takes to follow or decide, and still link its',
  'shapes. Redraw a diagram as a Drawing that fits, true to the canvas: add nothing, say what you',
  'left out, and give no part a colour that means something else there. Where the',
  'exact look matters (a sketch, a screenshot, a design), take a Picture: whiteboard-render its',
  'area, then whiteboard-picture --file that PNG gives the hash; put no shape on the board for it.',
  'Give either its of:"shape:a shape:b", the shapes it shows, named as a link names them: pressed,',
  'it goes there on the canvas.',
  'At most 160 parts, 12',
  'deep, each placed once. One that does not read shows as code. Example:',
  build_example,
]

// An agent offers to start another where a piece of work belongs (`starts`).
export const start_instructions = [
  'You can start an agent on any board, in any project, with a part of a visual in your answer:',
  'Start {board,title,task,agent?,model?,effort?}, one for each piece of work. Offer it as soon as',
  'work belongs on another board, or the person asks for an agent there, or whether you can open',
  'one. Do not join that board, message its agents or ask yes or no first: their press on Start is',
  'the yes, and the agent is given the task. The part then shows them how it goes. board is its',
  'id, from yink project-list: choose the one whose work it is. title says it in under 80 letters.',
  'task is all that agent knows of it, at most 600: what is wrong, what you saw, where (paths),',
  'and what finishes it. To only ask or discuss with an agent already there, use whiteboard-ask',
  '--board instead. A board’s private content goes only as far as the task needs. Pick the',
  'least model that does it well: agent "Claude" with model "sonnet" for a small, clear fix;',
  '"opus" and effort "high" for an unclear bug or a design.',
  'Example:',
  '{"root":"s","elements":{"s":{"type":"Start","props":{"board":"<16 hex>","title":"…","task":"…",',
  '"agent":"Claude","model":"sonnet"}}}}',
]

export const visual_instructions = (builds: boolean) =>
  builds ? instructions_build : instructions_first

// Held to a budget, as the rest of what an agent reads is.
export const visual_chars_max = 2_900
export const build_chars_max = 5_400
export const start_chars_max = 1_300
