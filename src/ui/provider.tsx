import { ChakraProvider, defaultSystem } from '@chakra-ui/react'
import { useLayoutEffect } from 'react'
import type { PropsWithChildren } from 'react'
import './styles.css'

export function Provider({ children }: PropsWithChildren) {
  useLayoutEffect(() => {
    const preference = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const mode = preference.matches ? 'dark' : 'light'
      const root = document.documentElement
      root.classList.remove('dark', 'light')
      root.classList.add(mode)
      root.dataset.theme = mode
      root.style.colorScheme = mode
    }

    apply()
    preference.addEventListener('change', apply)
    return () => preference.removeEventListener('change', apply)
  }, [])

  return <ChakraProvider value={defaultSystem}>{children}</ChakraProvider>
}
