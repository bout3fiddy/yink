export type PhoneLine = { latency_ms: number; bytes_sec: number; up_ms?: number }

export function phone_line({ latency_ms, bytes_sec, up_ms = 0 }: PhoneLine) {
  const create = RTCPeerConnection.prototype.createDataChannel
  const queue: { due: number; deliver: () => void }[] = []
  let available_ms = 0

  function drain() {
    while (queue.length) {
      const remaining_ms = queue[0]!.due - performance.now()
      if (remaining_ms > 0) {
        setTimeout(drain, Math.ceil(remaining_ms))
        return
      }
      queue.shift()!.deliver()
    }
  }

  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const channel = create.call(this, label, options)
    let receive: RTCDataChannel['onmessage'] = null
    Object.defineProperty(channel, 'onmessage', {
      get: () => receive,
      set: (listen) => { receive = listen },
    })
    channel.addEventListener('message', (event) => {
      if (queue.length >= 1024) throw new Error('Phone delivery queue full')
      const transit_ms = 1000 * event.data.byteLength / bytes_sec
      available_ms = Math.max(available_ms, performance.now() + latency_ms) + transit_ms
      const callback = receive
      function deliver() {
        if (callback === receive && channel.readyState === 'open') callback?.call(channel, event)
      }
      queue.push({ due: available_ms, deliver })
      if (queue.length === 1) drain()
    })
    if (up_ms > 0) {
      const send = channel.send.bind(channel)
      channel.send = ((data: never) => {
        setTimeout(() => channel.readyState === 'open' && send(data), up_ms)
      }) as RTCDataChannel['send']
    }
    return channel
  }
}
