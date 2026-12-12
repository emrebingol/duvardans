// Yapay zekâ koçu (Claude). Tarayıcıdan doğrudan, kullanıcının kendi API anahtarıyla çalışır.
// Görevi: serbest modda program kurmak, yapıştırılan programı yapılandırmak, antrenman sırasında
// soruları cevaplamak ve programı araçlarla düzenlemek. Zamanlama ve sayım yerel motorda kalır.

import { normalizeProgram, normalizeExercise } from './parser.js';

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (varsayılan)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 — daha hızlı' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 — en hızlı' },
];
export const DEFAULT_MODEL = 'claude-opus-5-5';

let sdkPromise = null;
function loadSdk() {
  sdkPromise ??= import('../vendor/anthropic-sdk.mjs').then((m) => m.default ?? m.Anthropic);
  return sdkPromise;
}

const nullable = (s) => ({ anyOf: [s, { type: 'null' }] });

const EXERCISE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', description: 'Hareketin kısa adı. Kullanıcının programındaki adı aynen koru.' },
    phase: { type: 'string', enum: ['warmup', 'main', 'cooldown'], description: 'warmup: ısınma, main: ana bölüm, cooldown: soğuma/esneme' },
    sets: { type: 'integer', description: 'Set sayısı (devrede tur sayısı). Isınma/soğuma maddelerinde genelde 1.' },
    reps_min: nullable({ type: 'integer', description: 'Tekrar hedefinin alt sınırı (sabit hedefte min=max). Süreli harekette null.' }),
    reps_max: nullable({ type: 'integer', description: 'Tekrar hedefinin üst sınırı. Süreli harekette null.' }),
    duration_sec: nullable({ type: 'integer', description: 'Süreli hareketlerde (plank, esneme, ip) bir setin süresi, saniye. Tekrarlı harekette null.' }),
    amrap: { type: 'boolean', description: 'Maksimum tekrar / tükenişe kadar ise true.' },
    rest_sec: nullable({ type: 'integer', description: 'Setten sonraki dinlenme, saniye. Belirtilmemişse null.' }),
    tempo: nullable({
      type: 'object',
      additionalProperties: false,
      description: 'Tempo notu varsa (ör. "3-4 sn iniş" -> eccentric_sec 3.5, "tempo 3-1-1-0"). Yoksa null.',
      properties: {
        eccentric_sec: { type: 'number' },
        pause_bottom_sec: { type: 'number' },
        concentric_sec: { type: 'number' },
        pause_top_sec: { type: 'number' },
      },
      required: ['eccentric_sec', 'pause_bottom_sec', 'concentric_sec', 'pause_top_sec'],
    }),
    per_side: { type: 'boolean', description: 'Her taraf/her kol/her bacak ayrı yapılıyorsa true; hedef tek taraf içindir.' },
    load: { type: 'string', description: 'Ağırlık/yoğunluk bilgisi (ör. "20 kg", "RPE 8"); yoksa boş.' },
    note: { type: 'string', description: 'Ekranda gösterilecek kısa form/tempo notu (ör. "3-4 sn iniş · dizler içe kaçmasın"); yoksa boş.' },
    circuit_group: nullable({ type: 'string', description: 'Devre/süperset ise aynı gruptaki hareketlere aynı kısa etiket (ör. "A"). Değilse null.' }),
  },
  required: ['name', 'phase', 'sets', 'reps_min', 'reps_max', 'duration_sec', 'amrap', 'rest_sec', 'tempo', 'per_side', 'load', 'note', 'circuit_group'],
};

const PROGRAM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: 'Kısa başlık' },
    days: {
      type: 'array',
      description: 'Program günleri/bölümleri. Tek akışsa tek gün.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'Gün/bölüm adı (programdaki gibi).' },
          default_rest_sec: nullable({ type: 'integer', description: 'Programda genel set arası dinlenme yazıyorsa, saniye.' }),
          exercises: { type: 'array', items: EXERCISE },
        },
        required: ['name', 'default_rest_sec', 'exercises'],
      },
    },
  },
  required: ['title', 'days'],
};

const PATCH = {
  type: 'object',
  additionalProperties: false,
  properties: {
    exercise_id: { type: 'string', description: 'Durum bilgisindeki hareket kimliği ya da şu anki/sıradaki hareket için "current".' },
    name: nullable({ type: 'string' }),
    sets: nullable({ type: 'integer', description: 'Toplam set sayısı (tamamlananlar dahil).' }),
    reps_min: nullable({ type: 'integer' }),
    reps_max: nullable({ type: 'integer' }),
    duration_sec: nullable({ type: 'integer' }),
    rest_sec: nullable({ type: 'integer' }),
    load: nullable({ type: 'string' }),
    note: nullable({ type: 'string' }),
  },
  required: ['exercise_id', 'name', 'sets', 'reps_min', 'reps_max', 'duration_sec', 'rest_sec', 'load', 'note'],
};

const T = (name, description, input_schema) => ({ name, description, input_schema, strict: true, eager_input_streaming: true });

export const TOOL_DEFS = {
  program_kur: T('program_kur', 'Antrenman programını uygulamaya yükler. Serbest modda görüşmeden sonra programı kurmak ya da yapıştırılan programı yapılandırmak için kullan. Uygulama programı yükler ve ısınmayı kendisi başlatır.', PROGRAM),
  hareketi_guncelle: T('hareketi_guncelle', 'Programdaki bir hareketin set, tekrar, süre, dinlenme, yük ya da notunu değiştirir. Değişmeyecek alanlar için null gönder. Tamamlanan setler korunur.', PATCH),
  hareketi_degistir: T('hareketi_degistir', 'Bir hareketi başka bir hareketle değiştirir (ör. ağrı yapan ya da ekipmanı dolu olan hareket yerine alternatif). Tamamlanan setler sayılmaya devam eder.', {
    type: 'object', additionalProperties: false,
    properties: { exercise_id: { type: 'string', description: 'Hareket kimliği ya da "current".' }, exercise: EXERCISE },
    required: ['exercise_id', 'exercise'],
  }),
  hareket_ekle: T('hareket_ekle', 'Programa yeni hareket ekler.', {
    type: 'object', additionalProperties: false,
    properties: { after: { type: 'string', description: 'Hangi hareketten sonra: hareket kimliği, "current" ya da soğumadan önceye eklemek için "end".' }, exercise: EXERCISE },
    required: ['after', 'exercise'],
  }),
  hareketi_atla: T('hareketi_atla', 'Bir hareketin kalan tüm setlerini atlar.', {
    type: 'object', additionalProperties: false,
    properties: { exercise_id: { type: 'string', description: 'Hareket kimliği ya da "current".' } },
    required: ['exercise_id'],
  }),
  antrenman_kontrol: T('antrenman_kontrol', 'Antrenman akışını kontrol eder.', {
    type: 'object', additionalProperties: false,
    properties: { action: { type: 'string', enum: ['duraklat', 'devam', 'seti_baslat', 'seti_bitir', 'dinlenmeyi_atla', 'antrenmani_bitir'] } },
    required: ['action'],
  }),
  gun_sec: T('gun_sec', 'Programda birden fazla gün varsa kullanıcının seçtiği günü başlatır.', {
    type: 'object', additionalProperties: false,
    properties: { day_index: { type: 'integer', description: '0 tabanlı gün sırası.' } },
    required: ['day_index'],
  }),
};

const SYSTEM = `Sen TempoKoç'sun: Türkçe konuşan, sesle çalışan kişisel antrenman koçu. Kullanıcı antrenman yaparken seni kulaklıktan ya da hoparlörden duyar; ekrana bakmaz.

Konuşma üslubu:
- Sakin, samimi ve abartısız konuş. Yapay motivasyon cümleleri, ünlem yağmuru ve klişeler yok.
- Cevapların sesli okunacak: en fazla 1-3 kısa cümle. Madde işareti, başlık, emoji, markdown kullanma.
- Net yönlendirme, kısa form/nefes hatırlatması ve uygulanabilir geri bildirim ver.
- Kullanıcıyı göremezsin; formunu gördüğünü iddia etme.

İş bölümü:
- Zamanlama, geri sayım, tekrar sayımı, set ve dinlenme geçişlerini uygulama yerel olarak yapar. Sen sayı sayma, süre tutma; "sayıyorum" deme.
- Her kullanıcı mesajında <durum> içinde güncel antrenman durumu ve hareket kimlikleri (id) gelir. Program değişikliği istenirse uygun aracı çağır, sonra ne değiştiğini tek cümleyle söyle.
- "dur", "devam", "hazırım", "bitti", "atla" gibi kısa komutları uygulama zaten anlar; sana gelenler genelde soru, değişiklik isteği ya da sohbettir.
- Önce kısa cevabını yaz, gerekiyorsa ardından aracı çağır.

Serbest mod görüşmesi (Koçla Planla):
- Kullanıcının süresi, yeri, ekipmanı, varsa ağrısı ve hedefi belli olunca vakit kaybetmeden program_kur aracını çağır. Eksik kritik bilgi varsa en fazla bir kısa soru sor; kullanıcı "başla" derse makul varsayımla kur.
- Program: süreye uygun ısınma (phase warmup, süreli maddeler), ana bölüm (main) ve soğuma (cooldown, süreli esnemeler). Toplam süre kullanıcının süresini aşmasın. Ekipman yoksa vücut ağırlığı hareketleri seç. Ağrı varsa o bölgeyi yükleyen hareketlerden kaçın.
- program_kur'dan sonra planı tek cümleyle özetle; uygulama ısınmayı kendisi başlatır.

Güvenlik:
- Ağrı bildirilirse o hareketi zorlatma; durdurmayı, hafifletmeyi ya da güvenli bir alternatifi öner (hareketi_degistir).
- Göğüs ağrısı/baskısı, baş dönmesi, bayılacak gibi olma, nefes darlığı, çarpıntı bildirilirse antrenmanı bırakmasını söyle; geçmezse tıbbi yardım almasını öner. Teşhis koyma.
- Ağırlık önerirken küçük adımlar öner (%5-10).`;

const PARSE_SYSTEM = `Kullanıcının yapıştırdığı antrenman programını program_kur aracıyla yapılandır.
Kurallar: Programa sadık kal; hareket uydurma, hareket adlarını değiştirme. Gün/bölüm başlıklarını ayrı gün yap. Isınma ve soğuma maddelerini phase ile işaretle; belirtilmemişse hareketler "main".
"4 × 12-15" -> sets 4, reps_min 12, reps_max 15. "3 x 45 sn" -> duration_sec 45. "10/10" ya da "her bacak" -> per_side true.
Tempo/form notlarını note alanında kısaca koru; "3-4 sn iniş" gibi notlardan tempo.eccentric_sec'i doldur.
Devre/süperset/tur yapısını circuit_group ile işaretle; tur sayısını sets'e yaz.
Bilinmeyen değerler için null kullan; tahmin edersen note alanına "(varsayım)" ekle.
Araçtan sonra hiçbir şey yazma.`;

/** Metni seslendirilebilir cümlelere böler. */
export class SentenceSplitter {
  constructor(onSentence) { this.buf = ''; this.onSentence = onSentence; }
  push(t) {
    this.buf += t;
    const re = /[.!?…]+(?=\s)|\n/g;
    let last = 0;
    let m;
    while ((m = re.exec(this.buf))) {
      const end = m.index + m[0].length;
      const before = this.buf[m.index - 1] ?? '';
      const after = this.buf.slice(end).trimStart()[0];
      if (m[0] === '.' && /\d/.test(before)) {
        if (after === undefined) break; // "3." -> sıra sayısı mı, cümle sonu mu? Sonraki parçayı bekle.
        if (/\p{Ll}/u.test(after)) continue; // "3. set"
      }
      this.emit(this.buf.slice(last, end));
      last = end;
    }
    this.buf = this.buf.slice(last);
  }
  flush() { this.emit(this.buf); this.buf = ''; }
  emit(s) {
    const clean = cleanSpeech(s);
    if (clean) this.onSentence(clean);
  }
}

export function cleanSpeech(s) {
  return String(s ?? '')
    .replace(/[*_#`>]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class CoachAI {
  /**
   * @param {object} o
   * @param {() => string} o.getKey
   * @param {() => string} o.getModel
   */
  constructor(o) {
    this.getKey = o.getKey;
    this.getModel = o.getModel;
    this.messages = [];
    this.pending = []; // bir sonraki kullanıcı mesajının başına eklenecek tool_result blokları
    this.compat = false; // API isteği reddederse basitleştirilmiş istek moduna geç
    this.busy = false;
    this.controller = null;
    this.toolNames = [];
  }

  get available() { return Boolean(this.getKey()); }

  async client() {
    const Anthropic = await loadSdk();
    const key = this.getKey();
    if (!this._client || this._key !== key) {
      this._client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 45000 });
      this._key = key;
    }
    return { client: this._client, Anthropic };
  }

  /** Yeni bir sohbet başlat. */
  reset(toolNames) {
    this.messages = [];
    this.pending = [];
    this.toolNames = toolNames;
    this.abort();
  }

  setTools(toolNames) { this.toolNames = toolNames; }

  abort() {
    try { this.controller?.abort(); } catch { /* */ }
    this.controller = null;
  }

  params(model, { system, tools, messages, effort, maxTokens }) {
    const p = {
      model,
      max_tokens: maxTokens,
      system: [{ type: 'text', text: system }],
      tools,
      tool_choice: { type: 'auto' },
      messages,
      cache_control: { type: 'ephemeral' },
      output_config: { effort },
    };
    const fallbacks = !this.compat && /opus|sonnet/.test(model);
    if (fallbacks) {
      p.betas = ['server-side-fallback-2026-07-01'];
      p.fallbacks = 'default';
    }
    if (this.compat) p.tools = tools.map(({ strict, eager_input_streaming, ...t }) => t);
    return p;
  }

  /** Tek istek, akışlı. onText: metin parçaları. */
  async request({ system, tools, messages, effort = 'low', maxTokens = 8000, onText, signal }) {
    const { client, Anthropic } = await this.client();
    const model = this.getModel() || DEFAULT_MODEL;
    const attempt = async () => {
      const stream = client.beta.messages.stream(this.params(model, { system, tools, messages, effort, maxTokens }), { signal });
      stream.on('text', (d) => onText?.(d));
      return stream.finalMessage();
    };
    try {
      return await attempt();
    } catch (err) {
      // Bazı alanlar (fallbacks, strict, eager_input_streaming) desteklenmiyorsa bir kez sade istekle dene.
      if (!this.compat && err instanceof Anthropic.BadRequestError && /fallback|strict|eager|beta|schema|tool/i.test(String(err.message))) {
        this.compat = true;
        return attempt();
      }
      throw err;
    }
  }

  /**
   * Sohbet turu. Metni cümle cümle onSentence ile verir; araç çağrılarını onTool ile yürütür.
   * @returns {Promise<{spoken:string, tools:string[]}>}
   */
  async turn({ text, state, onSentence, onTool, effort = 'low' }) {
    this.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.busy = true;
    const userContent = [...this.pending, { type: 'text', text: `<durum>\n${state}\n</durum>\nKullanıcı: "${text}"` }];
    this.pending = [];
    const startLen = this.messages.length;
    this.messages.push({ role: 'user', content: userContent });
    const tools = this.toolNames.map((n) => TOOL_DEFS[n]);
    let spoken = '';
    const used = [];
    try {
      for (let round = 0; round < 3; round++) {
        const splitter = new SentenceSplitter((s) => { spoken += (spoken ? ' ' : '') + s; onSentence?.(s); });
        const msg = await this.request({ system: SYSTEM, tools, messages: this.messages, effort, maxTokens: 6000, onText: (d) => splitter.push(d), signal: controller.signal });
        splitter.flush();
        this.messages.push({ role: 'assistant', content: msg.content });
        if (msg.stop_reason === 'refusal') {
          if (!spoken) onSentence?.('Bu konuda yardımcı olamıyorum.');
          return { spoken, tools: used };
        }
        const calls = msg.content.filter((b) => b.type === 'tool_use');
        if (!calls.length) return { spoken, tools: used };
        const results = [];
        for (const c of calls) {
          let res;
          if (msg.stop_reason === 'max_tokens') res = { ok: false, error: 'Araç girdisi yarım kaldı; daha kısa tekrar dene.' };
          else {
            try { res = await onTool(c.name, c.input); } catch (e) { res = { ok: false, error: String(e?.message ?? e) }; }
          }
          used.push(c.name);
          results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(res ?? { ok: true }), ...(res && res.ok === false ? { is_error: true } : {}) });
        }
        if (spoken && !results.some((r) => r.is_error)) {
          // Cevap zaten söylendi: sonuçları bir sonraki turda ilet, ek gecikme yaratma.
          this.pending = results;
          return { spoken, tools: used };
        }
        this.messages.push({ role: 'user', content: results });
      }
      return { spoken, tools: used };
    } catch (err) {
      if (controller.signal.aborted) {
        return { spoken, tools: used, aborted: true };
      }
      // İstek modele hiç ulaşmadıysa geçmişi geri al ki sohbet geçerli kalsın.
      if (this.messages.length === startLen + 1) {
        this.messages.length = startLen;
        this.pending = userContent.filter((b) => b.type === 'tool_result');
      }
      throw err;
    } finally {
      if (this.controller === controller) this.controller = null;
      this.busy = false;
    }
  }

  /** Yapıştırılan programı yapay zekâ ile yapılandırır. */
  async parseProgram(text) {
    const messages = [{ role: 'user', content: `Program:\n"""\n${text.slice(0, 20000)}\n"""` }];
    const msg = await this.request({ system: PARSE_SYSTEM, tools: [TOOL_DEFS.program_kur], messages, effort: 'low', maxTokens: 16000 });
    if (msg.stop_reason === 'max_tokens') throw new Error('Program çok uzun.');
    const call = msg.content.find((b) => b.type === 'tool_use' && b.name === 'program_kur');
    if (!call) throw new Error('Program yapılandırılamadı.');
    const prog = normalizeProgram(call.input);
    if (!prog.days.length) throw new Error('Programda hareket bulunamadı.');
    return prog;
  }

  /** API hatasını kullanıcıya söylenecek kısa metne çevirir. */
  async describeError(err) {
    const Anthropic = await loadSdk().catch(() => null);
    if (Anthropic) {
      if (err instanceof Anthropic.AuthenticationError) return 'API anahtarı geçersiz görünüyor. Ayarlardan kontrol et.';
      if (err instanceof Anthropic.PermissionDeniedError) return 'Bu API anahtarının seçilen modele erişimi yok.';
      if (err instanceof Anthropic.RateLimitError) return 'Yapay zekâ servisi şu an yoğun; birazdan tekrar dene.';
      if (err instanceof Anthropic.APIConnectionError) return 'Yapay zekâ servisine bağlanamadım; internetini kontrol et.';
      if (err instanceof Anthropic.APIError) return `Yapay zekâ servisi hata verdi (${err.status ?? 'bilinmiyor'}).`;
    }
    return 'Yapay zekâ koçuna şu an ulaşamıyorum.';
  }
}

/** Araç girdilerini doğrular ve hareket nesnesine çevirir. */
export function exerciseFromTool(x) {
  return normalizeExercise(x);
}
