require('dotenv').config();

const { SlashCommandBuilder, ChannelType } = require('discord.js');
// Reaproveita a fila de TTS e a entrada em canal de voz do /falar,
// para responder falando quando a pergunta vier do chat de um canal de voz.
const falar = require('./falar.js');

// --- Configuração do modelo (OpenRouter, mesma chave do TTS) ---
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MODEL = 'deepseek/deepseek-v4.1-flash';
const MAX_DISCORD_LENGTH = 1900;

function isVoiceChatChannel(channel) {
    if (!channel) return false;
    if (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice) {
        return true;
    }
    // Thread aberta a partir do chat de um canal de voz
    return channel.parent?.type === ChannelType.GuildVoice
        || channel.parent?.type === ChannelType.GuildStageVoice;
}

// Quebra a resposta em mensagens que caibam no limite de 2000 caracteres do Discord
function splitForDiscord(text, max = MAX_DISCORD_LENGTH) {
    if (text.length <= max) return [text];
    const parts = [];
    let rest = text;
    while (rest.length > max) {
        let cut = rest.lastIndexOf('\n', max);
        if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
        if (cut <= 0) cut = max;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
    }
    if (rest) parts.push(rest);
    return parts.filter(Boolean);
}

// Tira as marcações de emoção ([happy], [feliz]...) quando a resposta vai para texto
function stripEmotionTags(text) {
    return text.replace(/\s*\[[^\]]+\]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function askModel(question, { voice = false } = {}) {
    const apiKey = process.env.OPENROUTER_KEY || process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error('OPENROUTER_KEY não encontrada no .env');

    // Por voz a resposta vai ser lida em voz alta: curta e em frases faláveis.
    // Em texto pode ser uma resposta completa (em markdown do Discord).
    const system = voice
        ? 'Você é o PitaBot, um bot de Discord. Responda em português brasileiro, de forma breve e natural para ser lida em voz alta em um canal de voz: no máximo 2 ou 3 frases curtas, sem markdown, sem listas e sem links. Para dar entonação à fala, use marcações de emoção do modelo de voz entre colchetes, logo antes da frase afetada — ex.: [happy] (feliz), [excited] (animado), [sad] (triste), [calm] (calmo), [surprised] (surpreso), [curious] (curioso), [softly] (suave), [laughing] (rindo), [sighing] (suspirando). Use no máximo 1 ou 2 marcações no total, só quando combinarem com o tom da resposta.'
        : 'Você é o PitaBot, um bot de Discord. Responda em português brasileiro, de forma útil e direta. Pode usar formatação simples do Discord (negrito, listas curtas), mas nada de respostas gigantes: no máximo uns 1800 caracteres. Não use marcações de emoção entre colchetes (tipo [feliz]) — essas são só para as respostas por voz.';

    const response = await fetch(OPENROUTER_URL, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
            model: MODEL,
            messages: [
                { role: 'system', content: system },
                { role: 'user', content: question },
            ],
            temperature: 0.7,
        }),
    });

    if (!response.ok) {
        const body = (await response.text()).slice(0, 300);
        throw new Error(`OpenRouter (${MODEL}) falhou (${response.status}): ${body}`);
    }

    const data = await response.json();
    const answer = data.choices?.[0]?.message?.content?.trim();
    if (!answer) throw new Error(`OpenRouter (${MODEL}) retornou resposta vazia`);
    return answer;
}

// Entra no canal de voz do membro e fala a resposta, reaproveitando o /falar.
async function speakAnswer(answer, guild, member, client) {
    if (!guild || !member?.voice?.channel) {
        throw new Error('Você precisa estar em um canal de voz para eu responder falando.');
    }
    const state = falar.getState(guild.id);
    // joinUserVoiceChannel só usa .guild e .member da interação, então um
    // objeto simples serve tanto para o slash quanto para a menção.
    const voiceChannel = await falar.joinUserVoiceChannel({ guild, member }, state);
    falar.enqueue(state, answer, client.user.id);
    return voiceChannel;
}

// Chamado pelo index.js quando a mensagem menciona o bot.
// Devolve true se tratou a mensagem (para não cair nos outros handlers).
async function handleMention(message) {
    if (message.author.bot) return false;
    const botId = message.client?.user?.id;
    if (!botId || !message.mentions?.users?.has(botId)) return false;

    const question = message.content
        .replace(new RegExp(`<@!?${botId}>`, 'g'), '')
        .trim();

    if (!question) {
        await message.reply('Me pergunta alguma coisa! Me marca e escreve a pergunta, ou usa `/perguntar`.');
        return true;
    }

    const voice = isVoiceChatChannel(message.channel);

    let thinking = null;
    try {
        thinking = await message.reply('🤔 pensando...');
    } catch { /* sem permissão de escrita no canal: segue sem aviso */ }

    let answer;
    try {
        answer = await askModel(question.slice(0, 2000), { voice });
    } catch (err) {
        console.error('[perguntar]', err);
        const errorText = `Não consegui responder agora 😕 (${err.message})`;
        if (thinking) await thinking.edit(errorText).catch(() => {});
        else await message.reply(errorText).catch(() => {});
        return true;
    }

    if (voice) {
        try {
            const voiceChannel = await speakAnswer(answer, message.guild, message.member, message.client);
            if (thinking) await thinking.edit(`🎙️ Respondi por voz em ${voiceChannel.name}.`);
            return true;
        } catch (err) {
            console.error('[perguntar] não consegui responder por voz, mandando em texto:', err);
            // cai para a resposta em texto abaixo
        }
    }

    const chunks = splitForDiscord(voice ? stripEmotionTags(answer) : answer);
    if (thinking) {
        await thinking.edit(chunks[0]);
    } else {
        await message.reply(chunks[0]);
    }
    for (const chunk of chunks.slice(1)) {
        await message.channel.send(chunk);
    }
    return true;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('perguntar')
        .setDescription('Pergunta ao PitaBot (DeepSeek) — do chat de um canal de voz, ele responde falando!')
        .addStringOption((opt) =>
            opt
                .setName('pergunta')
                .setDescription('Sua pergunta')
                .setRequired(true)
                .setMaxLength(1500),
        ),

    // Usado pelo index.js no evento messageCreate (menção ao bot)
    handleMention,

    async execute(interaction) {
        const question = interaction.options.getString('pergunta', true);
        const voice = isVoiceChatChannel(interaction.channel);

        // deferReply público (não efêmero): todo mundo vê a resposta
        await interaction.deferReply();

        let answer;
        try {
            answer = await askModel(question, { voice });
        } catch (err) {
            console.error('[perguntar]', err);
            return interaction.editReply(`Não consegui responder agora 😕 (${err.message})`);
        }

        if (voice) {
            try {
                const voiceChannel = await speakAnswer(answer, interaction.guild, interaction.member, interaction.client);
                return interaction.editReply(`🎙️ Respondi por voz em ${voiceChannel.name}.`);
            } catch (err) {
                console.error('[perguntar] não consegui responder por voz, mandando em texto:', err);
                // cai para a resposta em texto abaixo
            }
        }

        const chunks = splitForDiscord(voice ? stripEmotionTags(answer) : answer);
        await interaction.editReply(chunks[0]);
        for (const chunk of chunks.slice(1)) {
            await interaction.followUp(chunk);
        }
    },
};