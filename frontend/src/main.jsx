import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import App from './App.jsx'
import { BASE_PATH } from './config/paths'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter basename={BASE_PATH === '/' ? undefined : BASE_PATH.replace(/\/$/, '')}>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
