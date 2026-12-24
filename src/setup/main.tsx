import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from '@/ui/provider'
import { SetupScreen } from '@/ui/components/SetupScreen'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider>
      <SetupScreen />
    </Provider>
  </StrictMode>,
)
