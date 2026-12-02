import { useEffect, useState } from 'react'

declare global {
  interface Window {
    api: { getAlias: () => Promise<string> }
  }
}

function App() {
  const [alias, setAlias] = useState('...')

  useEffect(() => {
    window.api.getAlias().then(setAlias)
  }, [])

  return (
    <div style={{ padding: 24, fontFamily: 'sans-serif' }}>
      <h1>MiniSend</h1>
      <p>Este dispositivo se llama: <b>{alias}</b></p>
    </div>
  )
}

export default App