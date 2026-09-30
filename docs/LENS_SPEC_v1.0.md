# LENS — Product & Technical Specification v1.0

**Status:** implementation-ready draft  
**Primary target:** macOS desktop  
**Primary user:** Gabriel / personal study workflow first  
**Product principle:** solve one real study problem extremely well before optimizing for scale or commercialization.

---

## 0. Executive summary

LENS is a desktop study environment centered on video. Its purpose is not to be “a chatbot beside YouTube”, but to create a **persistent study session** in which the user and an AI companion share the same context, reason together, preserve ideas, resume interrupted learning, challenge assumptions, and transform passive video watching into active study.

The first release focuses on YouTube videos and a macOS-style desktop application. The user watches a video inside LENS and can talk to the AI naturally by voice or text without leaving the video. The system knows the current timestamp, recent transcript, relevant earlier passages, the active reasoning thread, prior questions, saved hypotheses, open questions and long-term learning memories.

The core promise is:

> **You can stop today, return tomorrow, and continue the same line of thought from the exact point where you left off.**

LENS should feel less like a platform and more like an intelligent study companion that lives around the content.

---

# 1. Problem statement

The product exists to solve a concrete problem:

- Video is an effective study format for the primary user.
- Conversation greatly improves understanding.
- Leaving the video to ask a question creates friction.
- After leaving the video, the user may not return immediately.
- The context of the video and the context of the conversation are often lost.
- Passive watching makes attention drift.
- Dense written explanations can lead to abstraction and loss of focus.
- The user learns better through dialogue, examples, challenge, analogy, explanation and active recall.
- Returning to a video after a day or more should not require rebuilding context manually.

LENS should reduce all of those points of friction.

---

# 2. Product definition

## 2.1 What LENS is

LENS is a **persistent AI-assisted study session around video**.

The video is the primary source and visual center of the experience.

The AI companion:

- knows where the user is in the video;
- understands what was just said;
- remembers what the user asked;
- remembers hypotheses and unresolved questions;
- explains content in different ways;
- debates and challenges the user;
- tests understanding;
- produces examples;
- creates lightweight diagrams;
- resumes prior sessions;
- connects new material with previous study.

## 2.2 What LENS is not

LENS is not primarily:

- a YouTube summarizer;
- a general chatbot;
- a note-taking clone;
- a course marketplace;
- a gamified learning platform;
- a productivity dashboard;
- a social network;
- an LMS;
- a generic AI wrapper.

Any feature that makes LENS feel more like these categories must justify its existence by improving learning continuity.

---

# 3. Core product principles

## 3.1 The video is the home

The user should rarely need to leave the video context.

The primary layout remains video-first even while the user:

- asks a question;
- listens to an answer;
- saves an insight;
- starts a debate;
- creates a note;
- reviews the reasoning thread;
- marks a timestamp;
- requests an example.

## 3.2 Conversation must not become a distraction

AI responses are short by default.

Default answer target:

- 1–5 sentences for ordinary questions;
- concise voice response;
- expansion only when requested.

## 3.3 The AI shares context with the user

The user should be able to say:

- “não entendi isso”
- “por que isso importa?”
- “me dá um exemplo”
- “discorda de mim”
- “volta aí”
- “eu viajei”
- “o que ele quis dizer?”
- “isso não contradiz o que ele falou antes?”

without restating the context.

## 3.4 Memory is a core capability

Memory is not a later enhancement.

A session that cannot be resumed is a failed LENS session.

## 3.5 Study should remain active

The AI should not only answer.

It should also support:

- recall;
- understanding;
- application;
- explanation by the user;
- debate;
- hypothesis testing;
- contradiction;
- next-step planning.

## 3.6 The app must remain calm

Avoid:

- gamification noise;
- confetti;
- badge systems;
- unnecessary dashboards;
- excessive popovers;
- startup-style gradient overload;
- emoji-driven UI.

Use:

- macOS-like visual hierarchy;
- icons/SVG;
- restrained motion;
- dark-mode-first polish;
- minimal but expressive 3D where it serves the companion.

---

# 4. Naming and identity

## 4.1 Product name

**LENS**

LENS refers to focusing attention, examining a subject, and seeing context more clearly.

## 4.2 Companion name

Not yet finalized.

For implementation, use the internal identifier:

`lens_companion`

The companion should receive its own identity later.

Do not reuse Fawkes identity, orb or semantic baggage from previous projects.

## 4.3 Orb

A new 3D orb may be created specifically for LENS.

The orb is not required to represent a named character. It can represent the active AI presence.

Orb states:

- idle
- listening
- transcribing
- thinking
- speaking
- waiting
- muted
- error/retry

The orb should feel alive but restrained.

---

# 5. Primary interface

## 5.1 Main window

Desktop application with macOS-inspired presentation.

Primary structure:

```text
┌──────────────────────────────────────────────────────────────┐
│ LENS                                      Library   Settings │
├───────────────────────────────────┬──────────────────────────┤
│                                   │                          │
│                                   │      Companion           │
│             VIDEO                 │                          │
│                                   │   contextual dialogue    │
│                                   │                          │
│                                   │                          │
├───────────────────────────────────┴──────────────────────────┤
│ Timeline / markers / reasoning moments                      │
├──────────────────────────────────────────────────────────────┤
│ Ask   Note   Quiz   Save   Mark   Voice                     │
└──────────────────────────────────────────────────────────────┘
```

## 5.2 Visual direction

Reference: the first approved mockup from ideation.

Requirements:

- native-feeling macOS dark mode;
- graphite / black / slate palette;
- subtle glass only where useful;
- SF-like typography;
- no emoji;
- SVG/SF Symbols-like iconography;
- video visually dominant;
- companion panel secondary;
- timeline visible without feeling like an editor;
- orb subtle, premium and non-gimmicky.

---

# 6. Voice interaction

Voice is a core feature, not an optional accessory.

## 6.1 Primary interaction model

The user **does not need to hold a button while speaking**.

The intended interaction should resemble sending a voice message:

1. User taps microphone / voice button.
2. Recording begins.
3. User speaks naturally.
4. User taps stop/send.
5. Audio is transcribed.
6. Transcribed text becomes the user message.
7. The companion processes it using video + session context.
8. Response appears in text.
9. If voice response is enabled, audio playback begins.

Optional configuration:

- auto-send when recording stops;
- preview transcript before send;
- tap once to record / tap again to stop;
- keyboard shortcut to start/stop;
- voice reply on/off.

## 6.2 Live transcription behavior

During recording, LENS may show partial transcription for feedback.

The final committed transcript is the canonical user message.

Specialized terminology should be supported through transcription hints/context where possible:

- RBAC
- ABAC
- Kerberos
- JWT
- OAuth
- SAML
- HNSW
- pgvector
- OWASP
- CVE terminology
- names and historical terms

## 6.3 Video behavior during voice recording

Default:

- pause the video when voice capture starts;
- keep the timestamp frozen;
- record the user question;
- answer;
- offer to resume playback.

Configuration options:

- pause automatically;
- keep playing while recording;
- resume automatically after answer;
- never auto-resume.

## 6.4 Voice commands

LENS should support lightweight commands, for example:

- “pausa”
- “continua”
- “volta 20 segundos”
- “repete essa parte”
- “marca isso”
- “salva como insight”
- “isso é importante”
- “me dá um exemplo”
- “me mostra visualmente”
- “discorda de mim”
- “faz uma pergunta sobre isso”
- “eu viajei”
- “me coloca de volta no contexto”

Commands should be parsed as intents, not merely sent as ordinary chat when confidence is high.

---

# 7. Video ingestion

## 7.1 V1 source

YouTube.

Flow:

1. User pastes a YouTube URL.
2. LENS resolves video metadata.
3. Player opens inside LENS.
4. Transcript is acquired when available.
5. Transcript is normalized into timestamped chunks.
6. Embeddings are generated.
7. Study session starts.

## 7.2 Course-platform video

Not part of initial MVP.

Future options:

- local video import;
- local audio import;
- explicitly supported platform integrations;
- permitted browser capture/import where compatible with platform terms and technical restrictions.

Do not design V1 around bypassing DRM or closed platform controls.

## 7.3 Local media future path

Future supported types:

- MP4
- MOV
- MKV
- MP3
- M4A
- WAV

This enables study of legitimately owned/downloaded course content without requiring platform-specific integration.

---

# 8. Transcript architecture

## 8.1 Video transcript

Preferred order:

1. existing timestamped captions if reliable;
2. transcription pipeline when caption quality is insufficient or unavailable.

The transcript must preserve timing.

## 8.2 User voice transcription

For live microphone input:

- recommended OpenAI path: `gpt-live-transcribe`;
- WebRTC for browser/webview audio pipelines where suitable;
- WebSocket when server-side control is preferred.

For completed recordings:

- `gpt-transcribe`.

## 8.3 Chunking

Transcript chunks should have:

```ts
interface TranscriptChunk {
  id: string
  videoId: string
  startMs: number
  endMs: number
  text: string
  embedding?: number[]
  speaker?: string | null
  chapterId?: string | null
}
```

Recommended initial chunk strategy:

- semantic sentence boundaries where possible;
- approximately 20–60 seconds per chunk;
- small overlap between adjacent chunks;
- preserve original timing exactly enough for seek-to-source.

Avoid huge chunks.

Avoid fixed token chunking that destroys temporal meaning.

---

# 9. AI model strategy

## 9.1 Companion model

Initial default:

**GPT-6 Luna**

Reason:

- optimized for cost-sensitive high-volume work;
- appropriate for frequent focused dialogue;
- supports streaming;
- supports function calling;
- supports structured outputs;
- sufficient context window for large session retrieval payloads.

Model ID:

`gpt-6-luna`

## 9.2 Reasoning effort

Default companion chat:

`none` or `low`, depending on task quality.

Use higher reasoning selectively for:

- debate;
- contradiction analysis;
- complex cross-video synthesis;
- difficult conceptual questions;
- “prove/disprove my hypothesis”;
- end-of-session synthesis.

Do not use expensive/high reasoning for routine “what did he mean?” questions.

## 9.3 Response streaming

Always stream text when possible.

Perceived latency matters more than total completion time.

## 9.4 Model routing future option

Potential future router:

```text
simple contextual question → Luna
quiz generation             → Luna
classification              → Luna
complex debate              → Sol
hard synthesis              → Sol/Astra when explicitly requested
```

V1 may use Luna only.

---

# 10. Embeddings and vector retrieval

## 10.1 Database

PostgreSQL.

## 10.2 Vector extension

pgvector.

## 10.3 Index

HNSW.

HNSW is retained.

The architecture is therefore:

```text
PostgreSQL
   └── pgvector
        └── HNSW index
```

## 10.4 Why not Pinecone in V1

LENS does not currently need a separate managed vector database.

pgvector offers:

- relational and vector data in one place;
- simpler infrastructure;
- easier joins by user/session/video;
- fewer network hops;
- lower operational complexity;
- easier local development;
- sufficient performance for expected V1 scale.

Pinecone can be reconsidered if vector scale or query concurrency becomes independently dominant.

## 10.5 Abstraction boundary

Do not hard-wire the entire app to pgvector.

Use:

```ts
interface MemoryStore {
  semanticSearch(input: SemanticSearchInput): Promise<MemoryHit[]>
  saveMemory(input: SaveMemoryInput): Promise<void>
  updateMemory(input: UpdateMemoryInput): Promise<void>
  deleteMemory(id: string): Promise<void>
}
```

Implementation:

```text
MemoryStore
    └── PgVectorMemoryStore
```

Future:

```text
MemoryStore
    ├── PgVectorMemoryStore
    └── PineconeMemoryStore
```

---

# 11. Memory model

Memory has three mandatory levels.

## 11.1 Session memory

Scope: current study session.

Contains:

- current timestamp;
- recent dialogue;
- current reasoning thread;
- current hypotheses;
- nearby transcript;
- active open questions;
- recent markers;
- current mode;
- current learning goal.

## 11.2 Video memory

Scope: one video across one or more sessions.

Contains:

- all meaningful questions;
- hypotheses;
- notes;
- important concepts;
- unresolved questions;
- debate summaries;
- quiz performance;
- end-of-video synthesis;
- final session positions.

## 11.3 Global learning memory

Scope: all LENS study.

Contains:

- concepts repeatedly encountered;
- user hypotheses;
- conceptual connections;
- open questions across videos;
- areas of confidence/uncertainty;
- previous explanations that worked;
- recurring misconceptions;
- meaningful thought evolution.

This enables:

> “Tu lembra daquela aula em que a gente discutiu trust boundary?”

The system searches memories semantically and reconstructs relevant context.

---

# 12. Session persistence and resumption

## 12.1 Persistent state

A study session must persist at minimum:

```ts
interface StudySessionState {
  id: string
  userId: string
  videoId: string

  currentPositionMs: number

  activeThreadId?: string
  activeThreadSummary?: string

  latestMessageIds: string[]
  activeHypothesisIds: string[]
  openQuestionIds: string[]

  studyModeEnabled: boolean

  startedAt: string
  lastActiveAt: string
  completedAt?: string
}
```

## 12.2 Resume next day

Example:

User stops Monday at 43:18.

Tuesday:

LENS opens and shows:

> Você parou em 43:18.  
> A gente estava discutindo se a falha mostrada era de reasoning ou authorization.

Actions:

- Continue
- Recap first
- Open thread
- Start from earlier

When Continue is selected:

1. seek player to stored timestamp;
2. retrieve chunks around that timestamp;
3. load active thread summary;
4. retrieve relevant memories;
5. load recent conversational messages;
6. restore markers;
7. make companion ready.

No manual re-explanation should be necessary.

---

# 13. Context engine

This is the technical core of LENS.

## 13.1 Input sources

Each answer may use:

1. current timestamp;
2. nearby transcript;
3. current chapter;
4. semantically relevant video chunks;
5. active reasoning thread;
6. recent chat turns;
7. video memories;
8. global memories;
9. hypotheses;
10. open questions;
11. user-selected answer style;
12. study-mode state.

## 13.2 Retrieval pipeline

```text
User message
    │
    ├── timestamp
    ├── nearby transcript lookup
    ├── semantic transcript retrieval
    ├── active thread retrieval
    ├── memory retrieval
    ├── hypothesis/open-question retrieval
    │
    ▼
Context assembler
    │
    ▼
GPT-6 Luna
    │
    ├── answer
    ├── optional structured actions
    └── optional memory candidates
```

## 13.3 Parallel retrieval

Do independent retrieval tasks concurrently:

- temporal transcript;
- semantic transcript;
- memory;
- thread.

Do not run them serially unless dependencies require it.

## 13.4 Context budget principle

Never send the entire transcript or entire chat by default.

Send the smallest sufficient context.

Typical context:

```text
current time
+ recent transcript window
+ top semantic chunks
+ active thread summary
+ 3–8 recent turns
+ top relevant memories
```

## 13.5 Temporal retrieval

For deictic queries such as:

- “isso”
- “essa parte”
- “o que ele falou agora?”
- “por que isso?”
- “não entendi”

prioritize timestamp-local context before semantic search.

---

# 14. Reasoning thread

A thread represents an evolving line of thought.

Example:

```text
Red Team
   ↓
Trust Boundary
   ↓
Authorization
   ↓
Policy enforcement outside model
```

A thread can contain:

- title;
- summary;
- linked messages;
- linked timestamps;
- linked hypotheses;
- linked concepts;
- status: active / paused / resolved.

The companion should be able to resume a thread later.

---

# 15. Hypotheses

LENS must distinguish user hypotheses from ordinary notes.

Example:

> “Acho que agent security é mais um problema de authorization architecture do que alignment.”

Persist:

```ts
interface Hypothesis {
  id: string
  userId: string
  sessionId: string
  videoId?: string
  timestampMs?: number
  statement: string

  status: 'open' | 'supported' | 'challenged' | 'revised' | 'retired'

  confidence?: number
  createdAt: string
  updatedAt: string
}
```

Later sessions may:

- support;
- challenge;
- revise;
- connect;
- retire;

the hypothesis.

---

# 16. Open questions

A question may remain unresolved after the current video.

Example:

> Até que ponto a logística foi mais importante que o inverno em Barbarossa?

Persist as an open question.

Future content can trigger:

> Esse trecho parece relacionado a uma pergunta que você deixou aberta anteriormente.

Open questions should not become spam.

Only surface them when semantic relevance is strong.

---

# 17. Companion behavior

## 17.1 Default persona

The companion is:

- direct;
- conversational;
- intellectually honest;
- willing to disagree;
- concise;
- context-aware;
- non-patronizing;
- curious without constant questioning.

Avoid:

- fake enthusiasm;
- constant praise;
- lectures unless requested;
- repeating the user unnecessarily;
- disagreeing merely to appear intelligent.

## 17.2 Response modes

Supported modes:

### Direct
Fast answer.

### Simple
Explain with minimal jargon.

### Example
Give a concrete example.

### Analogy
Explain through analogy.

### Technical
More precise and domain-specific.

### Visual
Produce a diagram or lightweight visual.

### Compare
Compare two ideas.

### Challenge
Critique the user’s reasoning.

### Debate
Sustain an argument/counterargument exchange.

### Quiz
Ask questions instead of immediately explaining.

### Next Step
Recommend what to study next based on observed gaps.

---

# 18. “Explain with example”

This is a first-class feature.

Natural prompts:

- “me dá um exemplo”
- “exemplo simples”
- “me explica com uma situação real”
- “me dá um exemplo em cyber”
- “faz um contraexemplo”

Example RBAC:

```text
Usuário: Ana
   ↓
Role: Analista
   ↓
Permissions:
- visualizar relatórios
- exportar relatório

Usuário: Bruno
   ↓
Role: Admin
   ↓
Permissions:
- gerenciar usuários
- alterar roles
- visualizar relatórios
```

The AI should infer the minimum useful example complexity.

---

# 19. Lightweight visual explanation

Visual explanations should not require full image generation by default.

Preferred hierarchy:

## Level 1 — diagram/SVG

For:

- RBAC;
- auth flows;
- trust boundaries;
- timelines;
- architecture;
- dependency graphs;
- causal history chains.

Possible rendering technologies:

- native HTML/SVG;
- Mermaid-like internal representation transformed to controlled SVG;
- custom React diagram components.

## Level 2 — generated image

Reserved for:

- illustrative metaphors;
- richer conceptual visuals;
- cases where structured diagramming is insufficient.

A generated image should not delay ordinary explanation.

---

# 20. Debate mode

Debate is a core learning mode.

## 20.1 Goal

Force active reasoning rather than passive agreement.

## 20.2 Behavior

The companion should:

1. identify the user’s claim;
2. state what it agrees with;
3. identify weak assumptions;
4. produce counterarguments;
5. support disagreement with evidence/context;
6. allow the user to respond;
7. update the debate state;
8. avoid manufacturing disagreement when the claim is already well-supported.

## 20.3 Debate confidence

Disagreement should communicate uncertainty.

Possible internal fields:

```ts
interface ChallengeResult {
  claim: string
  objection: string
  evidence: string[]
  confidence: 'low' | 'medium' | 'high'
  sourceScope: 'video' | 'prior-study' | 'general-knowledge'
}
```

## 20.4 “Discorda de mim”

Explicit command.

The companion should challenge the strongest meaningful point, not nitpick wording.

---

# 21. Post-video active study

After video completion, LENS should offer a compact session finish state.

Options:

- Debate
- Test me
- Review concepts
- Revisit open questions
- Review hypotheses
- Next step

No celebratory gamification is required.

---

# 22. Question generation

Questions should test more than recall.

Three levels:

## 22.1 Recall

“What was said?”

Example:

> What is the function of the KDC?

## 22.2 Understanding

“Why does it work?”

Example:

> Why is the TGT useful instead of sending the password to every service?

## 22.3 Application

“Can you use it?”

Example:

> A user is authenticated but accesses a resource outside their role. Which control failed first and why?

Application questions should be prioritized in technical subjects.

---

# 23. “Prove you understood”

Natural command:

> “acho que entendi”

Companion response:

> “Então me explica com suas palavras…”

The user answers by voice or text.

LENS evaluates:

- correctness;
- missing qualifier;
- conceptual confusion;
- confidence;
- whether another example is needed.

It should not merely mark correct/incorrect.

---

# 24. Smart session ending

At the end of a session, LENS can produce:

```text
Session summary

3 ideas you developed
2 concepts that appear solid
1 point still uncertain
2 open questions
1 hypothesis revised
```

This summary becomes persistent memory.

---

# 25. Next Step engine

The user often asks:

> “qual o próximo passo?”

This becomes a first-class capability.

Inputs:

- concepts studied;
- unanswered questions;
- quiz errors;
- repeated confusion;
- video history;
- current learning path;
- hypotheses.

Output examples:

> Antes de avançar para Kerberos delegation, vale revisar trust boundaries por 10 minutos.

> Sua maior dúvida sobre Barbarossa ainda é logística. Um conteúdo sobre a Frente Oriental provavelmente rende mais agora do que ir direto para o Dia D.

Do not recommend merely based on popularity.

---

# 26. “Why this matters”

Do not implement as a separate feature or screen.

It is a response dimension available inside other explanation modes.

Possible answer shape:

```text
What it is
↓
Why it matters
↓
Where it appears in practice
```

---

# 27. “I drifted”

Command examples:

- “viajei”
- “não prestei atenção”
- “perdi os últimos minutos”

Behavior:

1. inspect recent playback interval;
2. identify last conceptual transition;
3. summarize what changed;
4. suggest replay start timestamp.

Example:

> Nos últimos dois minutos ele saiu de autenticação e entrou em constrained delegation. Faz sentido voltar para 22:38.

Actions:

- Replay from 22:38
- Give me a 20-second recap
- Continue anyway

---

# 28. Return-to-context

When user leaves and returns:

LENS should reconstruct the mental state, not merely restore playback.

Example:

> Você estava analisando se essa falha era authorization ou reasoning. O vídeo estava entrando no exemplo de policy enforcement.

This feature should use:

- saved timestamp;
- thread summary;
- latest hypothesis;
- latest question;
- local transcript.

---

# 29. Study Mode

Study Mode is optional and configurable.

Possible settings:

- pause when app loses focus;
- block/limit internal navigation while session is active;
- return-to-context card;
- shorter companion responses;
- proactive concept markers;
- auto-resume;
- notifications off;
- voice companion on/off;
- quiz suggestions;
- strict focus mode.

Important:

The user may prefer freedom to switch apps.

Therefore nothing should be forcibly locked by default.

---

# 30. Timeline markers

Initial types:

- Question
- Note
- Concept
- Important
- Insight

Future:

- Review later
- Hypothesis
- Open question
- Quiz failure

Each marker contains:

```ts
interface TimelineMarker {
  id: string
  sessionId: string
  videoId: string
  timestampMs: number
  type: 'question' | 'note' | 'concept' | 'important' | 'insight'
  title: string
  content?: string
  createdBy: 'user' | 'assistant'
}
```

Clicking a marker seeks the video.

---

# 31. Orb 3D

## 31.1 Technology

React Three Fiber.

Possible supporting technologies:

- Three.js shaders;
- postprocessing;
- restrained bloom;
- procedural noise;
- audio-driven displacement.

## 31.2 Behavior

### Idle
Slow breathing / surface movement.

### Listening
Directional waveform / surface response.

### Transcribing
Fine internal motion.

### Thinking
Internal orbital motion, controlled energy.

### Speaking
Amplitude-reactive pulse.

### Error
Muted/flattened state, not aggressive red alarm unless necessary.

## 31.3 Performance requirement

The orb must never meaningfully interfere with:

- video playback;
- audio;
- transcription;
- UI responsiveness.

Prefer:

- low geometry complexity;
- capped DPR;
- pause/reduce animation when hidden;
- adaptive quality on battery;
- reduced motion accessibility setting.

---

# 32. Latency requirements

Latency must be measured as a product metric.

## 32.1 Target perception

The companion should feel conversational.

Important metrics:

- voice-start latency;
- final-transcript latency;
- retrieval latency;
- time-to-first-token;
- time-to-first-audio;
- full response duration.

## 32.2 Target engineering budget

Initial targets, to be benchmarked rather than treated as vendor guarantees:

```text
local state capture       < 20 ms
temporal retrieval        < 50 ms typical
vector retrieval          < 100 ms typical
context assembly          < 30 ms
network/model latency     dominant variable
TTS                       streamed
```

## 32.3 Parallelism

Run in parallel when possible:

- temporal retrieval;
- semantic retrieval;
- memory retrieval;
- thread retrieval.

## 32.4 Perceived-latency tactics

- show transcription immediately;
- animate orb state;
- stream model output;
- stream TTS;
- cache transcript;
- cache embeddings;
- cache session state locally;
- use low reasoning for normal turns;
- precompute video chunks.

---

# 33. Cost strategy

## 33.1 GPT-6 Luna

At the time this spec was written, official API pricing lists GPT-6 Luna Standard short-context at approximately:

- $0.10 / 1M input tokens;
- $0.01 / 1M cached input tokens;
- $0.50 / 1M output tokens.

Do not hard-code pricing into product logic.

Create a cost configuration layer because prices may change.

## 33.2 Main cost categories

- companion inference;
- transcription;
- TTS;
- embeddings;
- image generation when used;
- database/hosting.

## 33.3 Cost control

- short answers by default;
- cache stable prompt prefix;
- reuse transcript embeddings;
- retrieval instead of full-history prompts;
- summarize inactive threads;
- avoid image generation when SVG is sufficient;
- optionally use local playback and local state persistence.

---

# 34. Data model

Core entities:

```text
User
Video
VideoChapter
TranscriptChunk
StudySession
Message
Thread
TimelineMarker
Hypothesis
OpenQuestion
Concept
UserConcept
Memory
Quiz
QuizQuestion
QuizAttempt
SessionSummary
UserSetting
```

---

# 35. Proposed PostgreSQL schema

## videos

```sql
id uuid primary key
source_type text
source_id text
source_url text
title text
duration_ms bigint
thumbnail_url text
created_at timestamptz
```

## transcript_chunks

```sql
id uuid primary key
video_id uuid references videos(id)
start_ms bigint
end_ms bigint
text text
embedding vector(...)
chapter_id uuid null
created_at timestamptz
```

Create HNSW index on embedding.

## study_sessions

```sql
id uuid primary key
user_id uuid
video_id uuid
current_position_ms bigint
active_thread_id uuid null
study_mode_enabled boolean
started_at timestamptz
last_active_at timestamptz
completed_at timestamptz null
```

## messages

```sql
id uuid primary key
session_id uuid
role text
text text
video_timestamp_ms bigint null
input_mode text -- text | voice
created_at timestamptz
```

## threads

```sql
id uuid primary key
session_id uuid
title text
summary text
status text
created_at timestamptz
updated_at timestamptz
```

## timeline_markers

```sql
id uuid primary key
session_id uuid
video_id uuid
timestamp_ms bigint
type text
title text
content text null
created_by text
created_at timestamptz
```

## hypotheses

```sql
id uuid primary key
user_id uuid
session_id uuid null
video_id uuid null
timestamp_ms bigint null
statement text
status text
embedding vector(...)
created_at timestamptz
updated_at timestamptz
```

## open_questions

```sql
id uuid primary key
user_id uuid
session_id uuid null
video_id uuid null
timestamp_ms bigint null
question text
status text
embedding vector(...)
created_at timestamptz
resolved_at timestamptz null
```

## memories

```sql
id uuid primary key
user_id uuid
scope text -- session | video | global
scope_id uuid null
memory_type text
content text
embedding vector(...)
importance float
created_at timestamptz
updated_at timestamptz
```

---

# 36. HNSW indexing strategy

Separate indexes can be useful for:

- transcript chunk embeddings;
- global memory embeddings;
- hypothesis embeddings;
- open-question embeddings.

Do not prematurely tune index parameters.

Initial priority:

- correctness;
- measured latency;
- recall quality.

Benchmark with real LENS content before tuning `m`, `ef_construction` and search parameters.

---

# 37. Local desktop architecture

## 37.1 Desktop shell

Tauri.

Benefits for this project:

- smaller runtime footprint than a typical Electron deployment;
- native desktop packaging;
- React frontend reuse;
- ability to bridge native capabilities through Rust/Tauri commands;
- appropriate for a macOS-first utility.

## 37.2 Frontend

- React
- TypeScript
- Tailwind CSS
- own design system
- R3F for orb only
- lightweight state management

Recommended state separation:

```text
UI state
Player state
Session state
Voice state
Companion state
Persistence state
```

## 37.3 Backend

Node.js + Fastify.

Responsibilities:

- auth;
- YouTube metadata orchestration;
- transcript processing;
- embeddings;
- context retrieval;
- model API calls;
- memory persistence;
- quiz generation;
- session summaries;
- cost instrumentation.

## 37.4 Real-time communication

Use WebSocket where needed for:

- streaming companion events;
- transcription relay when server-managed;
- session state sync.

Use WebRTC directly where it simplifies microphone-to-transcription streaming.

---

# 38. Player integration

Initial target:

YouTube IFrame API.

Required events:

- ready;
- play;
- pause;
- seek;
- currentTime;
- playback rate;
- ended.

LENS must maintain a reliable current timestamp.

Poll sparingly or update based on playback events.

Do not create unnecessary high-frequency React rerenders.

---

# 39. AI structured output

The companion should return structured metadata alongside natural language when applicable.

Example internal schema:

```json
{
  "answer": "string",
  "mode": "direct",
  "confidence": "medium",
  "source_scope": ["video"],
  "references": [
    {
      "type": "video_timestamp",
      "start_ms": 1934000,
      "end_ms": 1990000
    }
  ],
  "actions": [
    {
      "type": "suggest_marker",
      "marker_type": "concept",
      "title": "Trust Boundary"
    }
  ],
  "memory_candidates": []
}
```

The user only sees the natural interface.

---

# 40. Memory writing policy

Do not save every message as long-term memory.

A memory candidate should meet one or more:

- user explicitly asks to remember;
- meaningful hypothesis;
- repeated confusion;
- concept connection;
- unresolved question;
- important personal explanation preference;
- durable learning insight;
- session synthesis.

The system should avoid memory pollution.

---

# 41. Source grounding

Companion answers should distinguish source scopes.

Possible scopes:

- current video;
- another point in current video;
- prior LENS study;
- general model knowledge;
- web source, when enabled.

Example UI language:

> “Nesse vídeo…”

versus:

> “Isso não apareceu ainda no vídeo; complementando com conhecimento geral…”

This improves epistemic clarity.

---

# 42. Cross-video recall

User prompt:

> “Tu lembra daquela aula de Kerberos?”

Pipeline:

1. embed query;
2. search video-level and global memories;
3. rank by semantic similarity + recency + importance;
4. retrieve associated video/session metadata;
5. construct concise recall context;
6. answer;
7. offer to reopen relevant video/timestamp if appropriate.

---

# 43. Search

Future command palette / search:

Search across:

- videos;
- transcript;
- notes;
- hypotheses;
- open questions;
- concepts;
- conversations.

Example:

> “authorization”

Results can include:

```text
Video — Agent Security — 32:14
Hypothesis — authorization > reasoning
Question — "onde policy enforcement deveria acontecer?"
Insight — "modelo não deve ser autoridade final"
```

---

# 44. Quizzes

## 44.1 Trigger

- manually requested;
- post-video;
- post-chapter;
- optionally after a difficult section.

## 44.2 Types

- multiple choice;
- open answer;
- explain in your own words;
- scenario application;
- compare two concepts;
- diagnose a mistake.

## 44.3 Feedback

Feedback should explain:

- what was correct;
- what was missing;
- where in the video to revisit.

---

# 45. Visual example engine

Input:

- concept;
- current transcript;
- requested complexity;
- domain.

Output decision:

```text
Can structured diagram explain it?
    yes → SVG/diagram
    no  → image generation if enabled
```

Visual artifact types:

- flow chart;
- role-permission matrix;
- sequence diagram;
- timeline;
- causal chain;
- architecture diagram;
- comparison card.

---

# 46. History-specific learning support

Useful capabilities:

- chronological timeline;
- causal chain;
- actor/motive comparison;
- competing interpretations;
- identify oversimplification;
- “what changed before/after?”;
- map event relationships;
- debate historical causality.

Avoid presenting disputed historical interpretations as uncontested fact.

---

# 47. Cyber-specific learning support

Useful capabilities:

- safe architecture diagrams;
- permission models;
- protocol flows;
- trust boundaries;
- defensive threat modeling;
- secure synthetic labs;
- code explanation;
- compare authentication/authorization;
- quiz on reasoning and control boundaries.

LENS remains a study tool and should keep generated exercises synthetic and defensive by default.

---

# 48. Thought Trail

Future but strategically important.

Purpose:

Show how the user’s thinking evolved.

Example:

```text
Week 1
"Red team finds model failures."

↓ revised

Week 2
"Some failures are authorization failures."

↓ connected

Week 4
"Model reasoning and policy enforcement need separate controls."
```

This is not ordinary chat history.

It is a structured evolution of ideas.

---

# 49. Settings

## General

- theme
- font size
- reduce motion
- language

## Study

- Study Mode enabled
- pause on blur
- return-to-context
- proactive suggestions
- quiz suggestions
- answer length
- auto-resume playback

## Voice

- input device
- auto-send on stop
- show live transcript
- companion voice
- voice speed
- interrupt TTS when user records

## AI

- default answer depth
- debate strictness
- use general knowledge beyond video
- web lookup permission
- memory enabled
- visual explanation enabled

## Performance

- orb quality
- reduce orb animation on battery
- preload transcript
- local cache size

---

# 50. Keyboard shortcuts

Initial proposal:

```text
Space           play/pause when player focused
⌥ Space         start/stop voice recording
⌘ Enter         send text
⌘ Shift M       mark current moment
⌘ Shift I       save insight
⌘ Shift Q       quick quiz
⌘ Shift D       debate/challenge current idea
Esc             close overlays / return to video
```

Final shortcuts should avoid macOS conflicts.

---

# 51. MVP scope

## MVP 0.1 — Core session

Must have:

- Tauri app;
- approved macOS-style UI;
- YouTube player;
- current timestamp;
- transcript ingestion;
- transcript chunks;
- pgvector;
- HNSW;
- text companion;
- temporal retrieval;
- semantic retrieval;
- message persistence;
- session persistence;
- resume exactly where user stopped;
- basic timeline markers.

Goal:

> Prove that studying with a context-aware companion feels meaningfully better than leaving the video to chat elsewhere.

## MVP 0.2 — Voice

Add:

- tap-to-record;
- tap-to-stop;
- transcription;
- transcript preview optional;
- auto-send;
- AI response;
- TTS optional;
- video pause/resume behavior.

Goal:

> User can study without breaking flow to type.

## MVP 0.3 — Active learning

Add:

- quiz;
- prove-you-understood;
- examples;
- visual SVG explanations;
- challenge/disagree;
- debate mode;
- smart session ending;
- next-step engine.

## MVP 0.4 — Memory

Add/strengthen:

- hypotheses;
- open questions;
- video memory;
- global memory;
- cross-video recall;
- thread resumption.

Some minimal memory already exists before this version; this milestone makes it a first-class system.

---

# 52. V1 acceptance criteria

LENS v1 succeeds if the following scenario works smoothly:

1. User pastes a 90-minute YouTube history or cybersecurity video.
2. Video begins.
3. User watches for 15 minutes.
4. User taps microphone.
5. User asks a contextual question without naming the exact topic.
6. Video pauses.
7. Speech is transcribed.
8. Companion understands what “isso” refers to.
9. Companion responds concisely.
10. User requests an example.
11. Companion generates a useful example.
12. User asks for a visual.
13. LENS renders a simple diagram.
14. User says “discorda de mim”.
15. Companion challenges the hypothesis with justification.
16. User saves an insight.
17. User closes LENS.
18. Next day, user opens LENS.
19. App restores the exact video position and reasoning thread.
20. Companion recalls what they were discussing.
21. User finishes video.
22. LENS asks whether to test understanding.
23. User answers questions by voice.
24. LENS identifies one weakness.
25. User asks “qual o próximo passo?”
26. LENS recommends a logical next study action based on the session.

If this works and feels natural, the product has achieved its core purpose.

---

# 53. Non-goals for V1

Do not prioritize:

- social profiles;
- public feeds;
- badges;
- leaderboards;
- course marketplace;
- mobile app;
- collaborative classrooms;
- advanced billing;
- enterprise admin;
- complex Pinecone deployment;
- multi-agent orchestration;
- full knowledge graph UI;
- all course platforms;
- full image generation on every concept.

---

# 54. Security and privacy

## Secrets

- API keys never stored in frontend code.
- Use secure backend environment configuration.
- Desktop local secrets should use OS-safe storage where needed.

## Audio

Clearly define:

- whether temporary audio is stored;
- for how long;
- whether only transcript is persisted.

Preferred personal-use V1:

- do not persist raw microphone audio by default;
- persist transcript if session history is enabled.

## Local cache

Cache:

- transcript;
- thumbnails;
- session state;
- embeddings metadata where appropriate.

Sensitive data should not be written to logs unnecessarily.

---

# 55. Observability

Track technical metrics:

- transcription duration;
- transcription failure rate;
- vector query p50/p95;
- model TTFT;
- full turn latency;
- TTS start latency;
- memory retrieval hit quality;
- resume success;
- app crash rate.

Track product metrics locally initially:

- session duration;
- videos completed;
- interruptions;
- number of questions;
- debate usage;
- quiz completion;
- resume-after-day rate.

Do not let metrics become the product.

---

# 56. Evaluation plan

Create a small internal eval dataset.

## Context understanding

Questions like:

- “o que ele quis dizer com isso?”
- “isso contradiz o que falou antes?”
- “qual foi a ideia anterior?”
- “volta pra parte que explica isso”

## Memory

- ask about a session one day later;
- ask about a video one week later;
- ask about a hypothesis across videos.

## Cyber

- RBAC;
- trust boundaries;
- authentication vs authorization;
- Kerberos basics.

## History

- causal chains;
- chronology;
- competing explanations;
- historical continuity/change.

Score:

- factual correctness;
- correct source retrieval;
- useful concision;
- continuity;
- hallucination rate;
- memory precision.

---

# 57. OpenAI integration notes

Current intended API roles:

```text
GPT-6 Luna          companion reasoning/text
gpt-live-transcribe microphone live transcription
gpt-transcribe      completed audio/file transcription
embedding model     semantic retrieval
speech model        optional spoken companion response
image model         optional rich visual generation
```

Use Responses API for companion orchestration.

Prefer structured output/function calling for companion actions.

Pricing and model names are external dependencies and should live in configuration, not domain logic.

---

# 58. Suggested internal modules

```text
apps/
  desktop/

services/
  api/

packages/
  ui/
  domain/
  player/
  voice/
  ai/
  memory/
  retrieval/
  diagrams/
  schemas/
  telemetry/
```

Backend feature structure:

```text
src/
  modules/
    videos/
    transcripts/
    sessions/
    companion/
    memory/
    retrieval/
    voice/
    quizzes/
    hypotheses/
    markers/
    settings/
```

---

# 59. Suggested event model

Useful internal events:

```text
video.loaded
video.played
video.paused
video.seeked
video.completed

voice.recording_started
voice.recording_stopped
voice.transcript_partial
voice.transcript_final

companion.turn_started
companion.first_token
companion.turn_completed

marker.created
hypothesis.created
hypothesis.revised
question.opened
question.resolved

session.started
session.paused
session.resumed
session.completed
```

Events simplify logging, analytics and future features.

---

# 60. Companion tool contracts

Possible tools exposed to the model:

```text
seek_video(timestamp)
pause_video()
resume_video()

create_marker(...)
save_note(...)
save_insight(...)
create_hypothesis(...)
update_hypothesis(...)

create_open_question(...)
resolve_open_question(...)

search_video_transcript(...)
search_memories(...)
get_active_thread(...)
update_thread(...)

generate_quiz(...)
render_diagram(...)
```

Model should not receive unrestricted application control.

Use narrow typed tools.

---

# 61. Prompting principles

System behavior should include:

- video is primary context;
- distinguish video facts from external knowledge;
- default concise;
- ask only necessary follow-ups;
- challenge only with reason;
- do not overpraise;
- preserve user’s reasoning;
- never pretend a memory exists if retrieval did not find it;
- explicitly state when a claim is not supported by current video;
- use examples frequently when useful;
- favor spoken-style clarity for voice replies.

---

# 62. Cache strategy

V1 cache candidates:

- video metadata;
- transcript chunks;
- embeddings;
- current session state;
- latest retrieval results for nearby timestamps;
- stable prompt prefix.

Redis is not required initially.

Start with:

- PostgreSQL;
- local desktop cache;
- in-process short-lived cache.

Add Redis only when measured needs justify it.

---

# 63. Performance considerations

Expected local load is modest.

Main local resource consumers:

- video playback;
- WebView;
- R3F orb;
- app UI.

Server-side/network-bound work dominates:

- model calls;
- transcription;
- embeddings.

Optimize orb rendering and avoid unnecessary animation loops.

Use lazy loading for heavy views.

---

# 64. Offline behavior

Not required for full V1, but define graceful degradation.

If network disappears:

- video may continue if YouTube buffer allows;
- local notes still save;
- session timestamp still saves locally;
- voice recording may queue locally;
- AI requests display clear offline state;
- sync session when connection returns.

---

# 65. Failure handling

Examples:

## Transcription fails

Offer:

- retry;
- edit manually;
- keep recording locally for retry if user permits.

## Model request fails

Keep user message and show retry.

## Transcript unavailable

Inform user and optionally offer transcription/import path.

## Memory lookup finds nothing

Never fabricate recall.

Respond:

> “Não encontrei essa conversa nas memórias do LENS.”

## Video changes

Create or switch session explicitly.

---

# 66. Accessibility

Support:

- reduced motion;
- keyboard navigation;
- transcript text;
- adjustable text size;
- captions;
- high contrast;
- orb animations that are not essential for meaning;
- no information encoded by color alone.

---

# 67. Product questions already resolved

### Vector database?
Postgres + pgvector.

### ANN index?
HNSW.

### Pinecone?
Not in V1.

### Desktop shell?
Tauri.

### Backend?
Node.js + Fastify.

### Main model?
GPT-6 Luna initially.

### Voice?
Tap to start recording, tap to stop; no mandatory hold-to-talk.

### Source?
YouTube first.

### 3D?
Orb only / very targeted use.

### Emoji?
No.

### Visual style?
macOS-inspired, based on first approved mockup.

### Memory?
Mandatory.

### Cross-video memory?
Yes.

### Resume next day?
Yes, exact state + reasoning thread.

### Debate?
Yes.

### Questions/quiz?
Yes.

### Examples?
Yes.

### Visual explanations?
Yes, SVG/diagram first.

### “Why this matters”?
Integrated into explanation behavior, not separate module.

### Smart ending?
Yes.

### Next step?
Yes.

---

# 68. Remaining decisions that can wait for implementation testing

These should not block development:

- final companion name;
- exact orb shader;
- exact icon set;
- exact animation curve;
- exact transcript chunk length;
- exact HNSW parameters;
- exact model reasoning effort per mode;
- whether TTS is on by default;
- final keyboard shortcuts;
- whether proactive suggestions are on by default;
- exact visual diagram component library.

These should be decided with prototype data.

---

# 69. First implementation order

## Phase A — skeleton

1. Tauri project
2. React shell
3. main approved layout
4. YouTube player
5. player state store
6. Fastify API
7. Postgres
8. migrations

## Phase B — transcript

9. video metadata
10. transcript acquisition
11. chunking
12. embeddings
13. pgvector
14. HNSW
15. transcript timeline sync

## Phase C — companion

16. text input
17. timestamp-local retrieval
18. semantic retrieval
19. context assembler
20. GPT-6 Luna streaming
21. source timestamps
22. message persistence

## Phase D — persistence

23. session persistence
24. exact resume
25. thread state
26. markers
27. session summary

## Phase E — voice

28. microphone capture
29. tap start/stop
30. live transcription display
31. final transcript
32. auto-send
33. TTS optional
34. pause/resume policy

## Phase F — active study

35. examples
36. diagrams
37. challenge
38. debate
39. quiz
40. prove-you-understood
41. smart ending
42. next-step engine

## Phase G — long memory

43. hypotheses
44. open questions
45. video memory
46. global memory
47. cross-video retrieval
48. memory evals

## Phase H — polish

49. 3D orb
50. animation states
51. keyboard shortcuts
52. settings
53. latency instrumentation
54. error states
55. accessibility

---

# 70. Definition of done for first usable personal build

The first build is useful when Gabriel can:

- paste a YouTube video;
- watch it inside LENS;
- tap microphone;
- talk naturally;
- tap stop;
- see accurate transcription;
- receive an answer based on the exact current video moment;
- ask follow-up questions without repeating context;
- save an insight;
- close the app;
- reopen it next day;
- continue from the same timestamp;
- have the companion remember the active thread;
- finish the video;
- request questions;
- debate an idea;
- ask for the next step.

Everything beyond that is enhancement.

---

# 71. Core product statement

> **LENS is a persistent AI study environment where the user and the companion share the same video context, think together, preserve reasoning, and resume learning without losing the thread.**

That sentence should guide every product decision.

---

# 72. Technical principle

> **Persist state, retrieve selectively, stream early, and keep the video central.**

---

# 73. UX principle

> **Thought → speak → understand → continue.**

The user should not need to:

> pause → open another app → explain the context → ask → remember where they were → return.

LENS removes that break.

---

# 74. V1 north-star scenario

A successful LENS session should feel like:

> “Eu assisti uma aula inteira conversando com alguém que estava vendo a mesma coisa que eu, lembrava do que eu tinha pensado, me corrigiu quando eu forcei uma conclusão, me deu exemplos quando eu abstraí demais, e no outro dia continuou exatamente de onde a gente tinha parado.”

If the implementation achieves this experience, LENS has solved the original problem.

---

# 75. Official API references checked for this spec

This spec was aligned with current OpenAI documentation available on 2026-09-27 for:

- GPT-6 Luna model capabilities and pricing
- OpenAI model family guidance
- Realtime transcription
- Recorded transcription workflows

Official documentation:
- https://developers.openai.com/api/docs/models/gpt-6-luna
- https://developers.openai.com/api/docs/models
- https://developers.openai.com/api/docs/guides/realtime-transcription
- https://developers.openai.com/api/docs/guides/transcription
- https://developers.openai.com/api/docs/pricing

---

# 76. Final status

**Specification status:** ready to begin implementation.

The next artifact after this spec should be one of:

1. architecture decision records (ADRs);
2. SQL migration/schema v1;
3. API contract/OpenAPI spec;
4. frontend route/component map;
5. sprint backlog;
6. repository bootstrap.

Recommended immediate next step:

> **Bootstrap the repository and implement MVP 0.1 from player → transcript → timestamp-aware companion → persistence.**
