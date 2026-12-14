import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { observeReactMeasures } from './features/diagnostics/react-measures.ts'

if (import.meta.env.DEV) {
  const stop = observeReactMeasures()
  import.meta.hot?.dispose(stop)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
