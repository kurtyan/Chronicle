import { extractTickets } from './bts'

self.onmessage = ({ data }: MessageEvent<{ pattern: string; sources: string[] }>) => {
  self.postMessage(extractTickets(data.pattern, data.sources))
}
