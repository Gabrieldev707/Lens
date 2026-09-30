import { useConnectionStore } from '../../stores/connection'

/**
 * Shown while the local service does not answer (spec §64, §65): says what still works and
 * that LENS reconnects by itself. The video keeps playing; saved study is not lost.
 */
export function ConnectionBanner() {
  const online = useConnectionStore((s) => s.online)
  const checking = useConnectionStore((s) => s.checking)
  const check = useConnectionStore((s) => s.check)
  if (online) return null
  return (
    <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-hairline bg-raised px-4 py-2 text-ui">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-marker-important" />
      <p className="flex-1 text-label">
        O serviço local do LENS não está respondendo. O vídeo continua; perguntas, marcações e o progresso voltam a salvar quando ele reconectar.
      </p>
      <button type="button" onClick={() => void check()} disabled={checking} className="shrink-0 text-focus hover:underline disabled:opacity-50">
        {checking ? 'Verificando…' : 'Tentar agora'}
      </button>
    </div>
  )
}
