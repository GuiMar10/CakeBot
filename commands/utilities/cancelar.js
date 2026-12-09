const { SlashCommandBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('cancelar')
        .setDescription('Cancela alguém!'),
    async execute(interaction) {
        const cancelamentos = ['ser guei', 'trair o boy', 'andar de cavalo 👎', 'nenhum motivo']
        var random = Math.floor(Math.random() * cancelamentos.length);
        /*if (interaction.replace('+cancelar ', '').includes('<@')) {
            message.reply(`**${mescontent.replace('+cancelar ', '')}** foi cancelado por **${cancelamentos[random]}**!`)
        } else {
            message.reply(`Você precisa mencionar alguém!`)
        }*/
        await interaction.reply(`Foi cancelado por **${cancelamentos[random]}**!`);
    },
};