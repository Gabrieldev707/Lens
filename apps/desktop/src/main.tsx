import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { measureScrollbar } from './lib/appearance'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('#root element missing from index.html')

measureScrollbar()
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
