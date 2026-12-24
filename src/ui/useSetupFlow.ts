import { useEffect, useState } from 'react'
import { disconnect, getSnapshot, saveSettings, setShowOnUnfocus, startAuth, subscribe } from '@/shared/client'
import type { Settings, Snapshot } from '@/shared/types'

type Action = 'save' | 'authorize' | 'disconnect' | 'showOnUnfocus'

const actionErrors: Record<Action, string> = {
  save: 'Could not save your application. Check the Application ID and Client Secret, then try again.',
  authorize: 'Could not open Discord authorization. Try again.',
  disconnect: 'Could not end the Discord connection. Try again.',
  showOnUnfocus: 'Could not change when your status is shown. Try again.',
}

export function useSetupFlow() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [pending, setPending] = useState<Action | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    let receivedUpdate = false
    const unsubscribe = subscribe((next) => {
      receivedUpdate = true
      setSnapshot(next)
    })
    void getSnapshot().then(
      (initial) => {
        if (active && !receivedUpdate) setSnapshot(initial)
      },
      () => {
        if (active && !receivedUpdate) setLoadFailed(true)
      },
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  async function run(action: Action, command: () => Promise<Snapshot>) {
    setPending(action)
    setError(null)
    try {
      const next = await command()
      setSnapshot(next)
      return true
    } catch {
      setError(actionErrors[action])
      return false
    } finally {
      setPending(null)
    }
  }

  async function authorize(settings?: Settings, onSaved?: () => void) {
    if (settings) {
      if (!(await run('save', () => saveSettings(settings)))) return
      onSaved?.()
    }
    await run('authorize', startAuth)
  }

  return {
    snapshot,
    loadFailed,
    pending,
    error,
    authorize,
    endConnection: () => run('disconnect', disconnect),
    changeShowOnUnfocus: (enabled: boolean) =>
      run('showOnUnfocus', () => setShowOnUnfocus(enabled)),
  }
}
