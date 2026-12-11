const { Client, GatewayIntentBits, Collection, Events, MessageFlags } = require('discord.js');
require('dotenv').config();

const token = process.env.TOKEN;
if (!token) {
    console.error('Missing TOKEN environment variable. Set it in .env locally or in Railway Variables.');
    process.exit(1);
}
const fs = require('node:fs');
const path = require('node:path');
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
    ],
});

client.commands = new Collection();

const foldersPath = path.join(__dirname, 'commands');
const commandFolders = fs.readdirSync(foldersPath);

for (const folder of commandFolders) {
    const commandsPath = path.join(foldersPath, folder);
    const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        const command = require(filePath);
        // Set a new item in the Collection with the key as the command name and the value as the exported module
        if ('data' in command && 'execute' in command) {
            client.commands.set(command.data.name, command);
        } else {
            console.log(`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`);
        }
    }
}
const delay = ms => new Promise(res => setTimeout(res, ms));

client.login(token)

client.on('ready', () => {
    console.log(`Bot logado como ${client.user.tag}!`);
})

client.on(Events.InteractionCreate, async interaction => {
    if (!interaction.isChatInputCommand()) return;

    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
        console.error(`No command matching ${interaction.commandName} was found.`);
        return;
    }

    try {
        await command.execute(interaction);
    } catch (error) {
        console.error(error);
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp({ content: 'There was an error while executing this command!', flags: MessageFlags.Ephemeral });
        } else {
            await interaction.reply({ content: 'There was an error while executing this command!', flags: MessageFlags.Ephemeral });
        }
    }
});

client.on('messageCreate', async message => {
    // Menção ao bot = pergunta pro /perguntar (texto ou voz, conforme o canal)
    const perguntar = client.commands.get('perguntar');
    if (perguntar?.handleMention) {
        try {
            if (await perguntar.handleMention(message)) return;
        } catch (error) {
            console.error('[perguntar]', error);
        }
    }
    mescontent = message.content
    if (!message.author.bot) {
        if (mescontent.includes('+apagar ')) {
            const deleteCommandAuthor = message.author.id;
            if (mescontent.replace('+apagar ', '') == '0') {
                message.reply("Parece que você tentou apagar **0** mensagens. É como tentar apagar o mundial do palmeiras!")
            }
            var numberOfMessagestoDelete = mescontent.replace('+apagar ', '');
            if (numberOfMessagestoDelete > 0) {
                while (numberOfMessagestoDelete > 100) {
                    const fetched = await message.channel.messages.fetch({ limit: 100 });
                    message.channel.bulkDelete(fetched);
                    numberOfMessagestoDelete -= 100;
                }
                const fetched = await message.channel.messages.fetch({ limit: numberOfMessagestoDelete });
                message.channel.bulkDelete(fetched);
                numberOfMessagestoDelete = 0;
            }
        }
    }
})