require('dotenv').config();

const { SlashCommandBuilder, PermissionFlagsBits, Events } = require('discord.js');
const {
    joinVoiceChannel,
    createAudioPlayer,
    createAudioResource,
    AudioPlayerStatus,
    StreamType,
    VoiceConnectionStatus,
    entersState,
} = require('@discordjs/voice');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');

// --- Configuração do TTS (OpenRouter) ---
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/audio/speech';
// Modelos tentados em ordem: o padrão é o Fish Audio gratuito; se ele falhar
// (rate limit do free, indisponibilidade etc.), cai pro modelo anterior.
const TTS_MODELS = [
    {
        model: 'fish-audio/s3-pro:free',
        // Sem voice/instructions: o endpoint não publica lista de vozes
        // (omitir; string vazia é rejeitada). A língua é detectada do
        // texto, então pt-BR sai naturalmente.
        // Único modelo com clonagem: a voz dele é a clonada do ref.wav
        // (ver input_references em fetchSpeechPcm), para todos.
        supportsVoiceCloning: true,
        // Entende as marcações de emoção entre colchetes ([happy], [sad]...)
        supportsEmotionTags: true,
    },
    {
        model: 'qwen/qwen-audio-3.1-tts-flash',
        // Voz brasileira do Qwen-Audio-3.1-TTS Flash (equivalente pt-BR à Kore usada no Gemini).
        voice: 'qwen-audio-3.1-tts-flash-aurora_pt_br',
        instructions: 'Fale em português brasileiro (pt-BR), com pronúncia natural e clara.',
    },
];
const MAX_CHARS_PER_REQUEST = 700;

// --- Clonagem de voz no S3 ---
// A voz do S3 é clonada do ref.wav para todos os usuários: o modelo
// recebe o arquivo como referência (input_references) em toda fala.
const CLONE_REFERENCE_PATH = path.join(__dirname, '..', '..', 'voice', 'ref.wav');
// Transcrição do que é falado no ref.wav (atualizar se o arquivo mudar).
const CLONE_REFERENCE_TRANSCRIPT = 'Isso é um teste testando. Eu estou gravando agora a minha voz para testar se o microfone está funcionando. E agora eu espero que a minha voz esteja funcionando bem.';
let cloneReferencePromise = null;

// Lê o ref.wav uma vez (cacheado) e devolve como data URI base64.
// Se o arquivo faltar, loga o erro e devolve null: a fala sai com a voz
// padrão do S3 em vez de falhar.
function loadCloneReference() {
    if (!cloneReferencePromise) {
        cloneReferencePromise = fs.promises
            .readFile(CLONE_REFERENCE_PATH)
            .then((buf) => `data:audio/wav;base64,${buf.toString('base64')}`)
            .catch((err) => {
                console.error(`[falar] não consegui ler ${CLONE_REFERENCE_PATH} para clonar a voz:`, err.message);
                return null;
            });
    }
    return cloneReferencePromise;
}

// Estado por servidor: conexão de voz, player e fila de falas
const guildStates = new Map();
let chatListenerAttached = false;

function splitText(text, max = MAX_CHARS_PER_REQUEST) {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= max) return [clean];
    const parts = [];
    let current = '';
    for (const sentence of clean.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) || [clean]) {
        const s = sentence.trim();
        if (!s) continue;
        if (s.length > max) {
            for (const wordChunk of s.match(/\S+\s*/g) || [s]) {
                if ((current + wordChunk).trim().length > max && current.trim()) {
                    parts.push(current.trim());
                    current = '';
                }
                current += wordChunk;
            }
        } else if ((current + ' ' + s).trim().length > max && current.trim()) {
            parts.push(current.trim());
            current = s + ' ';
        } else {
            current += s + ' ';
        }
    }
    if (current.trim()) parts.push(current.trim());
    return parts.filter(Boolean);
}

// Pede o áudio (PCM s16le) de um trecho de texto ao OpenRouter.
// Tenta os modelos de TTS_MODELS em ordem até um responder com áudio.
// O modelo S3 recebe o ref.wav em input_references e clona essa voz;
// o fallback não recebe referência.
async function fetchSpeechPcm(text) {
    const apiKey = process.env.OPENROUTER_KEY || process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error('OPENROUTER_KEY não encontrada no .env');

    let lastError;
    for (const [index, { model, voice, instructions, supportsVoiceCloning, supportsEmotionTags }] of TTS_MODELS.entries()) {
        try {
            const cloneData = supportsVoiceCloning
                ? await loadCloneReference()
                : null;
            // As marcações de emoção ([happy], [feliz]...) só fazem sentido
            // no Fish; nos outros modelos elas seriam lidas em voz alta.
            const speechText = supportsEmotionTags
                ? text
                : text.replace(/\[[^\]]+\]/g, '').replace(/\s+/g, ' ').trim();
            const response = await fetch(OPENROUTER_URL, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    model,
                    input: speechText,
                    ...(voice ? { voice } : {}),
                    ...(instructions ? { instructions } : {}),
                    ...(cloneData ? {
                        input_references: [
                            { type: 'input_audio', input_audio: { data: cloneData } },
                            { type: 'text', text: CLONE_REFERENCE_TRANSCRIPT },
                        ],
                    } : {}),
                    response_format: 'pcm',
                }),
            });

            if (!response.ok) {
                const body = (await response.text()).slice(0, 300);
                throw new Error(`OpenRouter TTS (${model}) falhou (${response.status}): ${body}`);
            }

            const pcm = Buffer.from(await response.arrayBuffer());
            if (pcm.length === 0) throw new Error(`OpenRouter TTS (${model}) retornou áudio vazio`);

            // A taxa vem no Content-Type: audio/pcm;rate=24000;channels=1
            const rate = Number(/rate=(\d+)/.exec(response.headers.get('content-type') || '')?.[1]) || 24000;
            return { pcm, rate };
        } catch (err) {
            lastError = err;
            const next = TTS_MODELS[index + 1];
            console.error(`[falar] ${model} falhou:${next ? ` tentando ${next.model} em seguida.` : ''}`, err.message);
        }
    }
    throw lastError;
}

// O player do Discord quer PCM s16le a 48kHz estéreo;
// o TTS entrega mono (na taxa do header), então reamostramos e duplicamos o canal.
function to48kStereo(pcm, inputRate) {
    const mono = new Int16Array(Math.floor(pcm.length / 2));
    for (let i = 0; i < mono.length; i++) mono[i] = pcm.readInt16LE(i * 2);
    const ratio = 48000 / inputRate;
    const outLength = Math.floor(mono.length * ratio);
    const out = Buffer.alloc(outLength * 4); // 2 canais x 2 bytes
    for (let i = 0; i < outLength; i++) {
        const pos = i / ratio;
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const a = mono[idx] || 0;
        const b = mono[idx + 1] ?? a;
        const sample = Math.round(a + (b - a) * frac);
        out.writeInt16LE(sample, i * 4);
        out.writeInt16LE(sample, i * 4 + 2);
    }
    return out;
}

function waitForPlaybackEnd(player, timeoutMs) {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            player.off(AudioPlayerStatus.Idle, done);
            player.off('error', done);
            resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        player.once(AudioPlayerStatus.Idle, done);
        player.on('error', done);
    });
}

async function processQueue(state) {
    if (state.processing) return;
    state.processing = true;
    try {
        while (state.queue.length > 0) {
            const item = state.queue.shift();
            for (const chunk of splitText(item.text)) {
                if (!state.connection) break;
                try {
                    const { pcm, rate } = await fetchSpeechPcm(chunk);
                    if (!state.connection) break;
                    const resource = createAudioResource(
                        Readable.from([to48kStereo(pcm, rate)]),
                        { inputType: StreamType.Raw },
                    );
                    state.player.play(resource);
                    const seconds = pcm.length / 2 / rate;
                    await waitForPlaybackEnd(state.player, Math.min(seconds * 1000 + 20000, 300000));
                } catch (err) {
                    console.error('[falar] erro no TTS:', err.message);
                    try {
                        await state.lastInteraction?.followUp({
                            content: `Não consegui falar: ${err.message}`,
                            ephemeral: true,
                        });
                    } catch { /* interaction já expirou */ }
                }
            }
        }
    } finally {
        state.processing = false;
    }
}

function enqueue(state, text, speakerId = null) {
    state.lastSpeakerId = speakerId;
    state.queue.push({ text });
    processQueue(state).catch((err) => console.error('[falar]', err));
}

// Lê em voz alta o que for escrito no chat do canal de voz onde o bot está
function attachChatListener(client) {
    if (chatListenerAttached) return;
    chatListenerAttached = true;
    client.on(Events.MessageCreate, async (message) => {
        if (message.author.bot || !message.content.trim()) return;
        // Menção ao bot é pergunta pro /perguntar (que responde por voz ele mesmo): não ler em voz alta também
        if (message.mentions?.users?.has(client.user?.id)) return;
        if (message.content.startsWith('/') || message.content.startsWith('+')) return;
        const state = guildStates.get(message.guildId);
        if (!state?.connection || !state.speakChat) return;
        const channel = message.channel;
        const inVoiceChat =
            channel.id === state.channelId ||
            channel.parentId === state.channelId; // thread do canal de voz
        if (!inVoiceChat) return;
        const name = message.member?.displayName || message.author.username;
        const clean = message.content.replace(/<@!?\d+>/g, '').trim().slice(0, 450);
        if (!clean) return;
        // Só anuncia o autor se a última fala foi de outra pessoa
        const sameSpeaker = state.lastSpeakerId === message.author.id;
        enqueue(state, sameSpeaker ? clean : `${name} disse: ${clean}`, message.author.id);
    });
}

async function joinUserVoiceChannel(interaction, state) {
    const voiceChannel = interaction.member.voice.channel;
    const perms = voiceChannel.permissionsFor(interaction.guild.members.me);
    if (!perms.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
        throw new Error('Não tenho permissão de Connect/Speak nesse canal de voz.');
    }

    if (state.connection && state.channelId === voiceChannel.id) return voiceChannel;

    // Mudou de call: limpa a fila e entra na nova
    state.queue.length = 0;
    state.lastSpeakerId = null;
    state.connection?.destroy();
    state.connection = null;

    const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: interaction.guild.id,
        adapterCreator: interaction.guild.voiceAdapterCreator,
        selfDeaf: false,
    });
    connection.on('error', (err) => console.error('[falar] voz:', err.message));
    await entersState(connection, VoiceConnectionStatus.Ready, 20000);
    state.connection = connection;
    state.channelId = voiceChannel.id;
    connection.subscribe(state.player);
    return voiceChannel;
}

function getState(guildId) {
    if (!guildStates.has(guildId)) {
        guildStates.set(guildId, {
            connection: null,
            channelId: null,
            player: createAudioPlayer(),
            queue: [],
            processing: false,
            speakChat: false,
            lastInteraction: null,
            lastSpeakerId: null,
        });
    }
    return guildStates.get(guildId);
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('falar')
        .setDescription('Entra na sua call e fala em português usando TTS.')
        .addSubcommand((sub) =>
            sub
                .setName('texto')
                .setDescription('Entra na sua call e fala o texto informado.')
                .addStringOption((opt) =>
                    opt
                        .setName('texto')
                        .setDescription('O que o bot vai falar')
                        .setRequired(true)
                        .setMaxLength(1000),
                ),
        )
        .addSubcommand((sub) =>
            sub.setName('sair').setDescription('Para de falar e sai da call.'),
        ),

    async execute(interaction) {
        const state = getState(interaction.guildId);
        state.lastInteraction = interaction;

        if (interaction.options.getSubcommand() === 'sair') {
            state.queue.length = 0;
            state.lastSpeakerId = null;
            state.speakChat = false;
            state.player.stop(true);
            state.connection?.destroy();
            state.connection = null;
            state.channelId = null;
            return interaction.reply({
                content: 'Saí da call. Até logo!',
                ephemeral: true,
            });
        }

        if (!interaction.member?.voice?.channel) {
            return interaction.reply({
                content: 'Entre em um canal de voz primeiro, depois use /falar texto:...',
                ephemeral: true,
            });
        }

        await interaction.deferReply({ ephemeral: true });
        let voiceChannel;
        try {
            voiceChannel = await joinUserVoiceChannel(interaction, state);
        } catch (err) {
            console.error('[falar]', err);
            return interaction.editReply(
                `Não consegui entrar na call: ${err.message}`,
            );
        }

        state.speakChat = true;
        attachChatListener(interaction.client);
        enqueue(state, interaction.options.getString('texto', true), interaction.user.id);

        await interaction.editReply(
            `Entrei em ${voiceChannel.name} e vou falar o texto. ` +
            'Também vou ler o que mandarem no chat desta call — use /falar sair para eu sair.',
        );
    },
};

// Helpers reaproveitados pelo /perguntar para responder por voz no canal de voz
module.exports.getState = getState;
module.exports.joinUserVoiceChannel = joinUserVoiceChannel;
module.exports.enqueue = enqueue;
module.exports.attachChatListener = attachChatListener;