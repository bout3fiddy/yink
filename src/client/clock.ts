// The time of day as the chat says it beside a step or a message, "14:07": and wherever a time
// stands near those, as a workflow's run does over its steps.

const time_format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

export const time_of = (ms: number) => time_format.format(ms)
