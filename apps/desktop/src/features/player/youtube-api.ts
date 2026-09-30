/** Loads the YouTube IFrame Player API once and resolves with the global `YT` namespace. */

let loading: Promise<typeof YT> | null = null

declare global {
  interface Window {
    onYouTubeIframeAPIReady?: () => void
  }
}

export function loadYouTubeIframeApi(): Promise<typeof YT> {
  if (typeof window !== 'undefined' && window.YT?.Player) return Promise.resolve(window.YT)
  if (loading) return loading

  loading = new Promise<typeof YT>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      previous?.()
      resolve(window.YT)
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    script.onerror = () => {
      loading = null
      reject(new Error('Não foi possível carregar o player do YouTube. Verifique a conexão.'))
    }
    document.head.appendChild(script)
  })
  return loading
}
