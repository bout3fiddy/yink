// What an agent is told of visuals, by a host's primer and by whiteboard-directives alike.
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

export const visual_instructions = [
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

// Held to a budget, as the rest of what an agent reads is.
export const visual_chars_max = 2_900
