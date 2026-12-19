import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { ErrorBoundary } from './components/ErrorBoundary.jsx'
import { purgarDebugUnaVez } from './helpers/debugLog.js'

// Purga única e idempotente de logs/imágenes de diagnóstico acumulados
// antes del fix de privacidad del 19/12 (ver debugLog.js) -- antes de
// montar nada, corre una sola vez por dispositivo/navegador.
purgarDebugUnaVez();

// En el nivel más externo posible -- para atrapar cualquier excepción que
// ocurra en la reconciliación de React, sin importar en qué pantalla pasó
// ni si el usuario está logueado todavía. Ver ErrorBoundary.jsx.
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
