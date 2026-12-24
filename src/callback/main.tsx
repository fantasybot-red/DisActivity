import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from '@/ui/provider'
import CallbackApp from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider>
      <CallbackApp />
    </Provider>
  </StrictMode>,
)
