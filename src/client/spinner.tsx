// Under way, for as long as it takes: a quarter of a ring going round a faint one.
export function Spinner() {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 2 }
  return (
    <svg className="spinner" width="20" height="20" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="8" opacity="0.2" {...line} />
      <path d="M12 4a8 8 0 0 1 8 8" strokeLinecap="round" {...line} />
    </svg>
  )
}
