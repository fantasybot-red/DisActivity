import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, Badge, Box, Button, Flex, Heading, Input, Link, Spinner, Stack, Switch, Text, chakra } from '@chakra-ui/react'
import type { Snapshot } from '@/shared/types'
import { getActivityTimer } from '../activity-timer'
import { useSetupFlow } from '../useSetupFlow'

const portalUrl = 'https://discord.com/developers/applications'

type Flow = ReturnType<typeof useSetupFlow>

function RedirectGuide({ url }: { url: string }) {
  const [copyStatus, setCopyStatus] = useState('')

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(url)
      setCopyStatus('Copied redirect URL.')
    } catch {
      setCopyStatus('Select the redirect URL and copy it manually.')
    }
  }

  return (
    <Stack gap={3} borderWidth="1px" borderColor="border.subtle" bg="bg.subtle" borderRadius="lg" p={4}>
      <Stack gap={1.5}>
        <Heading as="h2" size="sm">Set up the redirect URL</Heading>
        <Text fontSize="sm" color="fg.muted">
          In the{' '}
          <Link href={portalUrl} target="_blank" rel="noopener noreferrer" color="fg" textDecoration="underline">
            Discord Developer Portal
          </Link>, open your app and enable Social SDK. Go to <strong>OAuth2 → Redirects → Add Redirect</strong>, paste this URL, then save your changes.
        </Text>
      </Stack>
      <Flex gap={2} minW={0}>
        <Input
          aria-label="Redirect URL"
          value={url}
          readOnly
          size="sm"
          bg="var(--app-bg)"
          minW={0}
          fontFamily="mono"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button type="button" variant="outline" size="sm" flexShrink={0} onClick={copyUrl}>
          Copy URL
        </Button>
      </Flex>
      <Box role="status" fontSize="xs" color="fg.muted" mt={copyStatus ? 0 : -3}>{copyStatus}</Box>
    </Stack>
  )
}

function ApplicationForm({ snapshot, flow }: { snapshot: Snapshot; flow: Flow }) {
  const [editing, setEditing] = useState(false)
  const [secret, setSecret] = useState('')
  const saved = Boolean(snapshot.settings.clientId && snapshot.hasClientSecret)
  const useSaved = saved && !editing
  const busy = flow.pending !== null

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (useSaved) {
      void flow.authorize()
      return
    }
    const data = new FormData(event.currentTarget)
    const clientId = String(data.get('clientId') ?? '').trim()
    const clientSecret = secret.trim()
    if (!clientSecret) {
      const input = event.currentTarget.elements.namedItem('clientSecret') as HTMLInputElement
      input.setCustomValidity('Enter your Client Secret.')
      input.reportValidity()
      return
    }
    void flow.authorize({ clientId, clientSecret }, () => {
      setSecret('')
      setEditing(false)
    })
  }

  return (
    <chakra.form display="flex" flexDirection="column" gap={5} onSubmit={submit}>
      {useSaved ? (
        <Flex gap={2} align="center" justify="space-between" wrap="wrap">
          <Stack gap={0.5} minW={0}>
            <Text fontWeight="semibold">Saved application</Text>
            <Text fontSize="sm" color="fg.muted" fontFamily="mono" overflowWrap="anywhere">{snapshot.settings.clientId}</Text>
          </Stack>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
            Edit application
          </Button>
        </Flex>
      ) : (
        <Stack gap={3}>
          <Stack gap={1.5}>
            <chakra.label htmlFor="clientId" fontSize="sm" fontWeight="semibold">Application ID</chakra.label>
            <Input
              id="clientId"
              name="clientId"
              defaultValue={snapshot.settings.clientId}
              autoComplete="off"
              inputMode="numeric"
              pattern="\s*[0-9]{17,20}\s*"
              title="Enter a 17–20-digit Discord Application ID."
              required
              disabled={busy}
            />
          </Stack>
          <Stack gap={1.5}>
            <chakra.label htmlFor="clientSecret" fontSize="sm" fontWeight="semibold">Client Secret</chakra.label>
            <Input
              id="clientSecret"
              name="clientSecret"
              type="password"
              value={secret}
              onChange={(event) => {
                event.currentTarget.setCustomValidity('')
                setSecret(event.currentTarget.value)
              }}
              autoComplete="new-password"
              aria-describedby="secret-note"
              spellCheck={false}
              required
              disabled={busy}
            />
            <Text id="secret-note" fontSize="xs" color="fg.muted">
              Use only your own Discord application. The Client Secret is stored locally without encryption.
            </Text>
          </Stack>
        </Stack>
      )}

      <RedirectGuide url={snapshot.redirectUri} />

      <Stack gap={2}>
        <Box borderWidth="1px" borderColor="border.subtle" bg="bg.subtle" borderRadius="lg" px={3} py={2}>
          <Text fontSize="sm" fontWeight="semibold">What Discord sees</Text>
          <Text id="sharing-disclosure" fontSize="sm" color="fg.muted">
            While connected, supported sites in your active tab can share playback details, links, and browsing details such as searches, page titles, and account names with Discord. Disconnect to stop sharing.
          </Text>
        </Box>
        <Button type="submit" colorPalette="blue" aria-describedby="sharing-disclosure" loading={busy} loadingText={flow.pending === 'save' ? 'Saving application…' : 'Opening Discord…'}>
          {useSaved ? 'Authorize saved application' : 'Save and authorize'}
        </Button>
        {editing && saved && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setSecret(''); setEditing(false) }}>
            Use saved application instead
          </Button>
        )}
      </Stack>
    </chakra.form>
  )
}

const activityLabels = { 0: 'Playing', 2: 'Listening to', 3: 'Watching', 5: 'Competing in' } as const

function ActivityArtwork({ name, image }: { name: string; image: string | null }) {
  const [failed, setFailed] = useState(false)

  return (
    <Box position="relative" display="grid" placeItems="center" boxSize="56px" flexShrink={0} overflow="hidden" borderRadius="lg" bg="bg.emphasized">
      <Text aria-hidden="true" fontWeight="bold" color="fg.muted">{name.trim().slice(0, 1).toUpperCase() || '•'}</Text>
      {image && !failed && (
        <chakra.img
          src={image}
          alt=""
          referrerPolicy="no-referrer"
          position="absolute"
          inset={0}
          boxSize="full"
          objectFit="cover"
          onError={() => setFailed(true)}
        />
      )}
    </Box>
  )
}

function ActivityTimer({ snapshot }: { snapshot: Snapshot }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [])

  const timer = getActivityTimer(snapshot, now)
  if (!timer) return null
  if (timer.kind === 'progress') {
    return (
      <Flex align="center" gap={2} mt={1} fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
        <Text>{timer.elapsed}</Text>
        <Box flex={1} aria-hidden="true" h="3px" overflow="hidden" borderRadius="full" bg="bg.emphasized">
          <Box h="full" w={`${timer.percent}%`} bg="blue.solid" />
        </Box>
        <Text>{timer.total}</Text>
      </Flex>
    )
  }
  return <Text mt={1} fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">{timer.text}</Text>
}

function PresencePreview({ snapshot }: { snapshot: Snapshot }) {
  const { activityName, activityTitle, activityState, activityType, activityImage, activityStart, activityEnd, activityButtons } = snapshot

  return (
    <Stack gap={2} p={3} borderWidth="1px" borderColor="border.subtle" borderRadius="lg" bg="bg.subtle">
      <Text fontSize="2xs" fontWeight="bold" color="fg.muted" textTransform="uppercase" letterSpacing="wider">
        {activityName && activityType !== null ? activityLabels[activityType] : 'Discord activity'}
      </Text>
      <Flex align="start" gap={3}>
        {activityName && <ActivityArtwork key={activityImage} name={activityName} image={activityImage} />}
        <Stack gap={0.5} minW={0} flex={1} overflowWrap="anywhere">
          <Stack gap={0.5} aria-live="polite" aria-atomic="true">
            <Text fontSize="sm" fontWeight="bold">{activityName || 'Nothing playing'}</Text>
            {activityName && activityTitle && <Text fontSize="sm">{activityTitle}</Text>}
            {activityName && activityState && <Text fontSize="xs" color="fg.muted">{activityState}</Text>}
          </Stack>
          {activityName && (activityStart !== null || activityEnd !== null) && (
            <ActivityTimer snapshot={snapshot} />
          )}
        </Stack>
      </Flex>
      {activityName && activityButtons.length > 0 && (
        <Stack gap={1.5}>
          {activityButtons.map(({ label, url }) => (
            <Button key={`${label}:${url}`} size="xs" variant="surface" asChild>
              <a href={url} target="_blank" rel="noopener noreferrer">{label}</a>
            </Button>
          ))}
        </Stack>
      )}
    </Stack>
  )
}

function ConnectionCard({ snapshot, flow }: { snapshot: Snapshot; flow: Flow }) {
  const { connection, user, showOnUnfocus } = snapshot
  const connected = connection === 'connected'
  const authorizing = connection === 'authorizing'
  const title = authorizing ? 'Waiting for Discord' : 'Connecting to Discord'

  return (
    <Stack gap={5}>
      {connected ? (
        <Flex align="center" gap={2} role="status">
          <Badge colorPalette="green" variant="subtle">Connected</Badge>
          {user && <Text fontSize="sm" color="fg.muted" minW={0} overflowWrap="anywhere">@{user.username}</Text>}
        </Flex>
      ) : (
        <Stack gap={2} role="status">
          <Heading as="h2" size="md">{title}</Heading>
          <Text fontSize="sm" color="fg.muted">
            {authorizing ? 'Finish authorization in the Discord tab that opened.' : 'The extension is establishing your Discord connection.'}
          </Text>
        </Stack>
      )}
      {connected && <PresencePreview snapshot={snapshot} />}
      {connected && (
        <Switch.Root
          display="flex"
          gap={3}
          alignItems="start"
          justifyContent="space-between"
          borderTopWidth="1px"
          borderColor="border.subtle"
          pt={3}
          colorPalette="blue"
          checked={showOnUnfocus}
          disabled={flow.pending !== null}
          onCheckedChange={({ checked }) => void flow.changeShowOnUnfocus(checked)}
        >
          <Switch.HiddenInput aria-describedby="unfocus-note" />
          <Stack as="span" gap={1}>
            <Switch.Label fontSize="sm" fontWeight="semibold">Show status when Chrome loses focus</Switch.Label>
            <Text as="span" id="unfocus-note" fontSize="sm" color="fg.muted">
              On keeps your last status visible on Discord. Off hides it until you return to Chrome.
            </Text>
          </Stack>
          <Switch.Control flexShrink={0} />
        </Switch.Root>
      )}
      <Button alignSelf="start" variant="outline" size="sm" onClick={() => void flow.endConnection()} disabled={flow.pending !== null}>
        {connected ? 'Disconnect' : 'Cancel'}
      </Button>
    </Stack>
  )
}

export function SetupScreen() {
  const flow = useSetupFlow()
  const { snapshot } = flow
  const showConnection = snapshot && ['connected', 'authorizing', 'connecting'].includes(snapshot.connection)
  const error = flow.error ?? (snapshot?.error ? 'Discord could not connect. Check your app settings and try again.' : null)

  return (
    <Box as="main" className="presence-page">
      <Stack className="presence-shell" gap={{ base: 5, sm: 7 }}>
        <Stack gap={2}>
          <Text className="presence-kicker">Discord Rich Presence</Text>
          <Heading as="h1" className="presence-title" size={{ base: '2xl', sm: '3xl' }}>DisActivity</Heading>
          <Text fontSize="sm" color="fg.muted">Connect your Discord application to share activity from your active tab.</Text>
        </Stack>
        <Stack className="presence-card" gap={4}>
          {snapshot ? (
            <>
              {error && (
                <Alert.Root status="error" role="alert">
                  <Alert.Content><Alert.Description>{error}</Alert.Description></Alert.Content>
                </Alert.Root>
              )}
              {showConnection ? <ConnectionCard snapshot={snapshot} flow={flow} /> : <ApplicationForm snapshot={snapshot} flow={flow} />}
            </>
          ) : flow.loadFailed ? (
            <Alert.Root status="error" role="alert">
              <Alert.Content><Alert.Description>Could not reach the extension. Reload this page and try again.</Alert.Description></Alert.Content>
            </Alert.Root>
          ) : (
            <Flex role="status" gap={3} align="center" color="fg.muted">
              <Spinner size="sm" />
              <Text fontSize="sm">Loading setup…</Text>
            </Flex>
          )}
        </Stack>
      </Stack>
    </Box>
  )
}
