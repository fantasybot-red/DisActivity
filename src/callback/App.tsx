import { useEffect, useState } from 'react'
import { Box, Button, Heading, Spinner, Stack, Text } from '@chakra-ui/react'
import { completeAuth } from '@/shared/client'

type Result = 'pending' | 'complete' | 'denied' | 'failed' | 'idle'

const copy: Record<Result, { title: string; detail: string }> = {
  pending: { title: 'Finishing Discord sign-in', detail: 'This usually takes a moment.' },
  complete: { title: 'Authorization complete', detail: 'Return to the extension to check your connection. Activity from supported sites is shared automatically once connected.' },
  denied: { title: 'Authorization declined', detail: 'Return to the extension if you want to try again.' },
  failed: { title: 'Could not finish authorization', detail: 'Check your Discord application and redirect URL, then try again from the extension.' },
  idle: { title: 'No authorization to finish', detail: 'Start sign-in from the extension.' },
}

// Both StrictMode effect passes observe the same result; the code is sent only once.
let result: Promise<Result> | undefined

function finishOnce(): Promise<Result> {
  if (result) return result

  const url = new URL(window.location.href)
  const hasCallback = ['code', 'state', 'error'].some((name) => url.searchParams.has(name))
  try {
    if (url.search || url.hash) window.history.replaceState(null, '', url.pathname)
  } catch {
    return (result = Promise.resolve('failed'))
  }

  result = hasCallback
    ? completeAuth(url.href).then(
        (snapshot) => snapshot.hasCredentials && (snapshot.connection === 'connecting' || snapshot.connection === 'connected') ? 'complete' : 'failed',
        (error: unknown) => error instanceof Error && /^Discord authorization failed: access_denied(?:\s|$|\()/.test(error.message) ? 'denied' : 'failed',
      )
    : Promise.resolve('idle')
  return result
}

export default function CallbackApp() {
  const [view, setView] = useState<Result>('pending')
  const [closeRequested, setCloseRequested] = useState(false)

  useEffect(() => {
    let active = true
    void finishOnce().then((next) => {
      if (active) setView(next)
    })
    return () => { active = false }
  }, [])

  return (
    <Box as="main" className="presence-page presence-page--callback">
      <Stack className="presence-shell presence-card" gap={5} align="start">
        <Stack gap={2} role="status">
          {view === 'pending' && <Spinner size="sm" color="blue.solid" />}
          <Heading as="h1" size="xl" className="presence-title">{copy[view].title}</Heading>
          <Text fontSize="sm" color="fg.muted">{copy[view].detail}</Text>
        </Stack>
        {view !== 'pending' && (
          <Button variant="outline" size="sm" onClick={() => { window.close(); setCloseRequested(true) }}>
            Close tab
          </Button>
        )}
        {closeRequested && <Text role="status" fontSize="sm" color="fg.muted">You can close this tab manually.</Text>}
      </Stack>
    </Box>
  )
}
