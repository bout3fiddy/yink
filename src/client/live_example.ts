import type { Source } from './live_session'

// A working file, also the example in Paper. Importing replaces it in a single undo step.
export const starter: Source = {
  name: 'Greenhouse.tsx',
  source: `import { useState } from 'react'

export default function Greenhouse() {
  const [plants, setPlants] = useState(1)

  const style = {
    background: 'var(--moss)', color: 'var(--green)',
    border: 0, borderRadius: 'var(--corner-m)',
    padding: '12px 20px', cursor: 'pointer'
  }

  return (
    <main style={{ display: 'grid', height: '100%', placeItems: 'center' }}>
      <button style={style} onClick={() => setPlants(plants + 1)}>
        Plants watered {plants}
      </button>
    </main>
  )
}`,
}
