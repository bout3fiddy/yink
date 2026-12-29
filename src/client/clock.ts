const time_format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

export const time_of = (ms: number) => time_format.format(ms)
