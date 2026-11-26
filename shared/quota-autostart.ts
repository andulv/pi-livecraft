import type { ExtensionSettingGroup } from './extension-settings.ts'

export const quotaAutostartGroupName = 'livecraft-quotas'
export const quotaAutostartSettingId = 'autostartPeriods'
export const quotaAutostartEnvironment = 'PI_LIVECRAFT_QUOTA_AUTOSTART'

/** Shared definition for the application-wide quota autostart preference. */
export const QUOTA_SETTINGS: ExtensionSettingGroup = {
  name: quotaAutostartGroupName,
  description: 'Application-wide quota usage controls for Pi Livecraft.',
  settings: [
    {
      id: quotaAutostartSettingId,
      label: 'Autostart unused period limits',
      description:
        'When enabled, Pi Livecraft sends one minimal request to start an inactive 5-hour or weekly plan window.',
      type: 'boolean',
      defaultValue: false,
      env: quotaAutostartEnvironment,
      effect: 'next-call',
    },
  ],
}
