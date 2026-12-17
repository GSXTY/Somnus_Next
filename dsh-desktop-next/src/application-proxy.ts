/** Apply the desktop's proxy choice only to its owned application session. */
export interface ApplicationProxySession {
  setProxy(config: { mode: 'direct' | 'system' }): Promise<void>
}

export async function configureApplicationProxy(
  applicationSession: ApplicationProxySession,
  useSystemProxy: boolean,
): Promise<'direct' | 'system'> {
  const mode = useSystemProxy ? 'system' : 'direct'
  // Await before any app document or net.fetch request. Skipping a system probe alone
  // does not change Chromium's independent proxy configuration.
  await applicationSession.setProxy({ mode })
  return mode
}
