/** Timeline zoom: the whole session, or the 10 minutes before its last activity. */
export type SessionDashboardZoom = 'all' | 'last10'

declare module 'claude-code' {
  interface PluginState {
    'session-dashboard': {
      /** Transcript path shown by both panes; '' = the current session. */
      session: string
      /** toolUseId of the agent whose details are shown; '' = none. */
      agent: string
      zoom: SessionDashboardZoom
      /** Bumped after a load or tail update so the panes redraw. */
      version: number
    }
  }
}
