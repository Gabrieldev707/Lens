import type { Settings, SettingsPatch } from '@lens/schemas'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useEscape } from '../../lib/escape-stack'
import { useDialogFocus } from '../../lib/use-dialog-focus'
import { isMac } from '../../lib/platform'
import { shortcutList } from '../../lib/shortcuts'
import { useSettingsStore } from '../../stores/settings'
import { useUiStore } from '../../stores/ui'
import { Diagnostics } from './Diagnostics'
import { Section } from './Section'

/** Voices of the TTS model (spec §49 "companion voice"). */
const VOICES = ['marin', 'cedar', 'coral', 'sage', 'ash', 'ballad', 'verse', 'alloy', 'echo', 'shimmer']

/**
 * Settings (spec §49). Changes apply immediately and persist; nothing is locked by default
 * (§29), and every option says what it does in plain words. Options without an effect in
 * V1 (web lookup, local cache size, UI language) are left out, see ADR-014.
 */
export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLElement>(null)
  useDialogFocus(dialogRef)
  const settings = useSettingsStore((s) => s.settings)
  const initialSection = useUiStore((s) => s.settingsSection)
  const update = useSettingsStore((s) => s.update)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])

  useEscape(onClose)
  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((all) => {
        // Without the microphone permission every device reads as "", and "default" and
        // "communications" are aliases of a real device: none of them is a choice of its own.
        const inputs = all.filter((d) => d.kind === 'audioinput' && d.deviceId !== '' && d.deviceId !== 'default' && d.deviceId !== 'communications')
        setDevices(inputs.filter((d, i) => inputs.findIndex((other) => other.deviceId === d.deviceId) === i))
      })
      .catch(() => undefined)
  }, [])

  const set = <K extends keyof Settings>(section: K, values: Partial<Settings[K]>) =>
    void update({ [section]: values } as SettingsPatch)

  return (
    // Above hints (z-40), inset like the other panels.
    <div className="absolute inset-0 z-50 flex justify-end bg-black/30 p-3" onClick={onClose}>
      <aside
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(event) => event.stopPropagation()}
        className="glass flex h-full w-[420px] flex-col overflow-hidden rounded-panel shadow-2xl"
      >
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-hairline px-5">
          <h2 id="settings-title" className="text-title font-semibold">
            Ajustes
          </h2>
          <button type="button" onClick={onClose} aria-label="Fechar ajustes" className="rounded-control p-1.5 text-secondary hover:bg-hover hover:text-label">
            <X size={16} />
          </button>
        </header>
        <div className="flex-1 space-y-2 overflow-y-auto px-5 py-5">
          <Section title="Geral" initiallyOpen={initialSection === 'Geral'}>
            <Choice
              label="Tema"
              value={settings.general.theme}
              options={[
                ['dark', 'Escuro'],
                ['light', 'Claro'],
                ['system', 'Sistema'],
              ]}
              onChange={(theme) => set('general', { theme })}
            />
            <Range
              label="Tamanho do texto"
              value={settings.general.fontScale}
              min={0.85}
              max={1.4}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(fontScale) => set('general', { fontScale })}
            />
            <Toggle
              label="Alto contraste"
              hint="Textos secundários, bordas e foco mais fortes."
              checked={settings.general.highContrast}
              onChange={(highContrast) => set('general', { highContrast })}
            />
            <Toggle
              label="Reduzir movimento"
              hint="Desliga animações, inclusive a do orb. O estado do companion continua escrito."
              checked={settings.general.reduceMotion}
              onChange={(reduceMotion) => set('general', { reduceMotion })}
            />
            <Choice
              label="Idioma das respostas"
              value={settings.general.language}
              options={[
                ['pt-BR', 'Português'],
                ['en', 'English'],
              ]}
              onChange={(language) => set('general', { language })}
            />
          </Section>

          <Section title="Estudo" initiallyOpen={initialSection === 'Estudo'}>
            <Toggle
              label="Oferecer retomada ao abrir"
              hint="Ao abrir o LENS, mostra onde você parou e o que estava discutindo."
              checked={settings.study.returnToContext}
              onChange={(returnToContext) => set('study', { returnToContext })}
            />
            <Toggle
              label="Modo estudo"
              hint="Liga os comportamentos de foco abaixo. Nada é bloqueado."
              checked={settings.study.studyModeEnabled}
              onChange={(studyModeEnabled) => set('study', { studyModeEnabled })}
            />
            <Toggle
              label="Pausar quando o LENS perde o foco"
              hint="O vídeo pausa se você trocar de aplicativo."
              disabled={!settings.study.studyModeEnabled}
              checked={settings.study.pauseOnBlur}
              onChange={(pauseOnBlur) => set('study', { pauseOnBlur })}
            />
            <Toggle
              label="Sugerir quiz ao fim de capítulos"
              hint="Um convite discreto; o vídeo não para."
              checked={settings.study.quizSuggestions}
              onChange={(quizSuggestions) => set('study', { quizSuggestions })}
            />
            <Toggle
              label="Marcar conceitos-chave por conta própria"
              hint="O companion pode, raramente, marcar um conceito na linha do tempo sem você pedir."
              checked={settings.study.proactiveSuggestions}
              onChange={(proactiveSuggestions) => set('study', { proactiveSuggestions })}
            />
          </Section>

          <Section title="Voz" initiallyOpen={initialSection === 'Voz'}>
            <p className="text-caption text-secondary">Ao parar, a transcrição aparece no campo de mensagem para você revisar e enviar.</p>
            <Choice
              label="Vídeo enquanto você fala"
              value={settings.voice.videoWhileRecording}
              options={[
                ['pause', 'Pausar'],
                ['keep_playing', 'Continuar tocando'],
              ]}
              onChange={(videoWhileRecording) => set('voice', { videoWhileRecording })}
            />
            <Choice
              label="Depois da resposta"
              value={settings.voice.resumeAfterAnswer}
              options={[
                ['offer', 'Oferecer continuar'],
                ['auto', 'Continuar sozinho'],
                ['never', 'Deixar pausado'],
              ]}
              onChange={(resumeAfterAnswer) => set('voice', { resumeAfterAnswer })}
            />
            <Toggle
              label="Responder em voz"
              hint="O companion lê em voz alta as respostas às perguntas feitas por voz."
              checked={settings.voice.replyWithVoice}
              onChange={(replyWithVoice) => set('voice', { replyWithVoice })}
            />
            <Toggle
              label="Parar a fala do companion quando eu gravar"
              checked={settings.voice.interruptTtsOnRecord}
              onChange={(interruptTtsOnRecord) => set('voice', { interruptTtsOnRecord })}
            />
            <Select
              label="Voz do companion"
              value={settings.voice.companionVoice}
              options={VOICES.map((v) => [v, v[0]?.toUpperCase() + v.slice(1)])}
              onChange={(companionVoice) => set('voice', { companionVoice })}
            />
            <Range
              label="Velocidade da voz"
              value={settings.voice.voiceSpeed}
              min={0.75}
              max={1.5}
              step={0.05}
              format={(v) => `${v.toFixed(2)}×`}
              onChange={(voiceSpeed) => set('voice', { voiceSpeed })}
            />
            <Select
              label="Microfone"
              value={settings.voice.inputDeviceId ?? ''}
              options={[['', 'Padrão do sistema'], ...devices.map((d, i): [string, string] => [d.deviceId, d.label || `Microfone ${i + 1}`])]}
              onChange={(id) => set('voice', { inputDeviceId: id === '' ? null : id })}
            />
            <MicrophoneCheck deviceId={settings.voice.inputDeviceId} />
          </Section>

          <Section title="Companion" initiallyOpen={initialSection === 'Companion'}>
            <Choice
              label="Tamanho das respostas"
              value={settings.study.answerLength}
              options={[
                ['short', 'Curtas'],
                ['medium', 'Médias'],
                ['long', 'Longas'],
              ]}
              onChange={(answerLength) => set('study', { answerLength })}
            />
            <Choice
              label="Profundidade das explicações"
              value={settings.ai.answerDepth}
              options={[
                ['concise', 'Direta'],
                ['balanced', 'Equilibrada'],
                ['deep', 'Profunda'],
              ]}
              onChange={(answerDepth) => set('ai', { answerDepth })}
            />
            <Choice
              label="Rigor no debate"
              value={settings.ai.debateStrictness}
              options={[
                ['gentle', 'Gentil'],
                ['balanced', 'Equilibrado'],
                ['strict', 'Rigoroso'],
              ]}
              onChange={(debateStrictness) => set('ai', { debateStrictness })}
            />
            <Toggle
              label="Complementar com conhecimento geral"
              hint="Desligado: o companion se limita ao que o vídeo diz."
              checked={settings.ai.useGeneralKnowledge}
              onChange={(useGeneralKnowledge) => set('ai', { useGeneralKnowledge })}
            />
            <Toggle
              label="Explicações visuais"
              hint="O companion pode desenhar pequenos diagramas quando ajudam."
              checked={settings.ai.visualExplanations}
              onChange={(visualExplanations) => set('ai', { visualExplanations })}
            />
            <Toggle
              label="Usar memórias de estudos anteriores"
              hint="Desligado: nada é lido nem guardado entre sessões."
              checked={settings.ai.memoryEnabled}
              onChange={(memoryEnabled) => set('ai', { memoryEnabled })}
            />
          </Section>

          <Section title="Avançado" initiallyOpen={initialSection === 'Avançado'}>
            <Choice
              label="Orb"
              value={settings.performance.orbQuality}
              options={[
                ['off', 'Desligado'],
                ['low', 'Leve'],
                ['medium', 'Médio'],
                ['high', 'Alto'],
              ]}
              onChange={(orbQuality) => set('performance', { orbQuality })}
            />
            <Toggle
              label="Economizar o orb na bateria"
              checked={settings.performance.reduceOrbOnBattery}
              onChange={(reduceOrbOnBattery) => set('performance', { reduceOrbOnBattery })}
            />
            <Toggle
              label="Preparar a transcrição ao adicionar o vídeo"
              hint="Desligado: a transcrição só é baixada e indexada quando você abre o vídeo."
              checked={settings.performance.preloadTranscript}
              onChange={(preloadTranscript) => set('performance', { preloadTranscript })}
            />
            <h4 className="border-t border-separator pt-4 text-ui font-medium text-label">Atalhos</h4>
            <dl className="space-y-1.5">
              {shortcutList(isMac).map((shortcut) => (
                <div key={shortcut.action} className="flex items-baseline justify-between gap-4">
                  <dt className="text-ui text-secondary">{shortcut.label}</dt>
                  <dd>
                    <kbd className="rounded-[5px] border border-separator bg-window px-1.5 py-0.5 font-sans text-caption text-label">{shortcut.keys}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
            <Diagnostics />
          </Section>
        </div>
      </aside>
    </div>
  )
}

function MicrophoneCheck({ deviceId }: { deviceId: string | null }) {
  const [status, setStatus] = useState('')
  const streamRef = useRef<MediaStream | null>(null)
  const contextRef = useRef<AudioContext | null>(null)
  const stop = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    void contextRef.current?.close()
    contextRef.current = null
  }
  useEffect(() => () => stop(), [])
  const check = async () => {
    setStatus('Testando o microfone… fale por dois segundos.')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true })
      streamRef.current = stream
      const context = new AudioContext()
      contextRef.current = context
      await context.resume()
      const analyser = context.createAnalyser()
      analyser.fftSize = 512
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Uint8Array(analyser.fftSize)
      let heard = false
      for (let i = 0; i < 10; i++) {
        analyser.getByteTimeDomainData(samples)
        const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample - 128)), 0)
        if (peak > 6) heard = true
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      setStatus(heard ? 'Microfone funcionando: sua voz foi detectada.' : 'Microfone conectado, mas sem voz detectada. Confira o dispositivo e tente de novo.')
    } catch {
      setStatus('Não foi possível acessar o microfone. Confira a permissão do aplicativo.')
    } finally {
      stop()
    }
  }
  return (
    <div className="flex items-center justify-between gap-3 rounded-control bg-window px-3 py-2">
      <p role="status" className="text-caption text-secondary">{status || 'Confira se o microfone está captando sua voz.'}</p>
      <button type="button" onClick={() => void check()} className="shrink-0 text-caption font-medium text-focus hover:underline">Testar microfone</button>
    </div>
  )
}

function Toggle(props: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className={`flex items-start justify-between gap-4 ${props.disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <span>
        <span className="block text-ui text-label">{props.label}</span>
        {props.hint && <span className="mt-0.5 block text-caption text-secondary">{props.hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.checked)}
        className="mt-0.5 h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-hover transition-colors before:block before:size-4 before:translate-x-0.5 before:translate-y-0.5 before:rounded-full before:bg-label before:transition-transform checked:bg-focus checked:before:translate-x-[18px] disabled:cursor-default"
      />
    </label>
  )
}

function Choice<T extends string>(props: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return (
    <fieldset>
      <legend className="text-ui text-label">{props.label}</legend>
      <div className="mt-1.5 flex rounded-control bg-window p-0.5">
        {props.options.map(([value, label]) => (
          <label
            key={value}
            className="flex-1 cursor-pointer rounded-[5px] py-1 text-center text-caption text-secondary transition-colors has-checked:bg-raised has-checked:text-label has-focus-visible:outline-2 has-focus-visible:outline-focus"
          >
            <input type="radio" className="sr-only" checked={props.value === value} onChange={() => props.onChange(value)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Select(props: { label: string; value: string; options: [string, string][]; onChange: (value: string) => void }) {
  return (
    <label className="block">
      <span className="text-ui text-label">{props.label}</span>
      <select
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        className="mt-1.5 h-8 w-full rounded-control border border-separator bg-window px-2 text-ui text-label outline-none focus:border-focus"
      >
        {props.options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  )
}

function Range(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (value: number) => void
}) {
  return (
    <label className="block">
      <span className="flex justify-between text-ui text-label">
        {props.label}
        <span className="tabular text-secondary">{props.format(props.value)}</span>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(event) => props.onChange(Number(event.target.value))}
        className="mt-1.5 w-full accent-[var(--color-focus)]"
      />
    </label>
  )
}
