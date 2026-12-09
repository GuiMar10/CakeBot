const { SlashCommandBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('apagar')
        .setDescription('Apaga 100 msg!'),
    async execute(interaction) {
        var numberOfMessagestoDelete = 100;
        if (numberOfMessagestoDelete > 0) {
            while (numberOfMessagestoDelete > 100) {
                const fetched = await interaction.channel.messages.fetch({ limit: 100 });
                interaction.channel.bulkDelete(fetched);
                numberOfMessagestoDelete -= 100;
            }
            const fetched = await interaction.channel.messages.fetch({ limit: numberOfMessagestoDelete });
            interaction.channel.bulkDelete(fetched);
            numberOfMessagestoDelete = 0;
        }
    },
};