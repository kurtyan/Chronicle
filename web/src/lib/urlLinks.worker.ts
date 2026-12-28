import { extractUrls } from './urlLinks'

self.onmessage = ({ data }: MessageEvent<{ pattern: string; sources: string[] }>) => {
  self.postMessage(extractUrls(data.pattern, data.sources))
}
