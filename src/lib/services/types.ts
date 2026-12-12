export type Service = {
  shortLabel: string
  label: string
  plistFilePath: string
}

export type ServiceListStatus = {
  label: string
  pid: string
  lastCode: number
}

export type ServiceStatus = {
  label: string
  installed: boolean
  loaded: boolean
  running: boolean
  pid: string
  lastError: boolean
}
