const { SlashCommandBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('vidente')
        .setDescription('Pita responde sua pergunta!'),
    async execute(interaction) {
        var random = Math.floor(Math.random() * 4);
        var respostasvidente = ['Provavelmente sim', 'Sim', 'Provavelmente não', 'Não'];
        const exampleEmbed = {
            title: `**🌀 VIDENTE 🌀**`,
            description: `\nVou responder à sua pergunta: \nA resposta é:\n**${respostasvidente[random]}**.`,
        };

        await interaction.reply({ embeds: [exampleEmbed] });
    },
};