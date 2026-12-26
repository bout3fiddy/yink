// Every name Yink's page and its libraries find without asking, but those of the language itself.
// Each is given to the packed page from its window: what a browser has is simulated there, and
// what no browser has is there as nothing. `screen.test.ts` holds this list to the packed text.

// Read again at each use, because the page changes them, or they change by themselves.
export const names_live = [
  'fetch', 'WebSocket', 'innerWidth', 'innerHeight', 'pageXOffset', 'pageYOffset', 'localStorage',
  'sessionStorage', 'indexedDB',
]

// Only the packing puts these in.
export const names_packed = ['__yink_env', '__yink_part', '__yink_part_run', '__yink_turn']

export const names_window = [
  'AbortController', 'Animation', 'AudioContext', 'AudioWorkletNode', 'Blob', 'BroadcastChannel',
  'CSS', 'CSSStyleRule', 'ClipboardEvent', 'ClipboardItem', 'CloseEvent', 'CustomEvent',
  'DOMException', 'DOMParser', 'DOMRect', 'DataTransfer', 'DecompressionStream',
  'DocumentFragment', 'DragEvent', 'Element', 'Event', 'EventTarget', 'File', 'FileReader',
  'FontFace', 'HTMLAnchorElement', 'HTMLCanvasElement', 'HTMLElement', 'HTMLFormElement',
  'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLVideoElement', 'Headers', 'IDBCursor',
  'IDBDatabase', 'IDBIndex', 'IDBObjectStore', 'IDBRequest', 'IDBTransaction', 'Image',
  'IntersectionObserver', 'KeyboardEvent', 'KeyframeEffect', 'MediaRecorder', 'MessageChannel',
  'MessageEvent', 'MutationObserver', 'Node', 'NodeFilter', 'OfflineAudioContext',
  'OffscreenCanvas', 'Path2D', 'PerformanceObserver', 'PointerEvent', 'RTCPeerConnection', 'Range',
  'ReadableStream', 'Request', 'ResizeObserver', 'Response', 'SVGElement', 'ShadowRoot',
  'TransformStream', 'URL', 'VideoFrame', 'WheelEvent', 'Window', 'Worker', 'XMLHttpRequest',
  'XMLSerializer', 'atob', 'btoa', 'cancelAnimationFrame', 'cancelIdleCallback',
  'createImageBitmap', 'document', 'getComputedStyle', 'getSelection', 'history', 'location',
  'matchMedia', 'navigator', 'reportError', 'requestAnimationFrame', 'requestIdleCallback', 'self',
  'window',
]

// Known to other runtimes and to no browser, and looked for by libraries.
export const names_nowhere = [
  'Buffer', 'MSApp', 'define', 'os', 'angular', '__webpack_nonce__',
  '__REACT_DEVTOOLS_GLOBAL_HOOK__',
]

export const page_names = [...names_window, ...names_packed, ...names_nowhere]

// Of the language, which a window has too: libraries look there for what the page really has.
export const names_language = [
  'Object', 'Function', 'Array', 'Number', 'Boolean', 'String', 'Symbol', 'BigInt', 'Promise',
  'RegExp', 'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError',
  'TypeError', 'URIError', 'Math', 'JSON', 'Intl', 'Reflect', 'Proxy', 'Map', 'Set', 'WeakMap',
  'WeakSet', 'WeakRef', 'FinalizationRegistry', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView',
  'Atomics', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'structuredClone', 'TextEncoder', 'TextDecoder', 'URLSearchParams',
]
