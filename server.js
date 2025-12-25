const express = require('express');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http);

app.use(express.static('public'));

const rooms = {}; // roomCode -> { hostId, numGroups, playersPerGroup, players, groups, buzzed, firstBuzzer, groupNames }

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
    return code;
}

io.on('connection', (socket) => {
    console.log('🔗 New connection:', socket.id);

    // Host creates room
    socket.on('createRoom', (data) => {
        const { numGroups, playersPerGroup, groupNames } = data;
        const roomCode = generateRoomCode();
        rooms[roomCode] = {
            hostId: socket.id,
            numGroups,
            playersPerGroup,
            players: {}, // socketId -> { name, groupNumber }
            groups: {}, // groupNumber -> [socketIds]
            groupNames: groupNames || {}, // groupNumber -> custom name
            buzzed: false,
            firstBuzzer: null
        };
        
        // Initialize groups with provided names or defaults
        for (let i = 1; i <= numGroups; i++) {
            rooms[roomCode].groups[i] = [];
            if (!rooms[roomCode].groupNames[i]) {
                rooms[roomCode].groupNames[i] = `Group ${i}`;
            }
        }
        
        socket.join(roomCode);
        socket.roomCode = roomCode;
        socket.emit('roomCreated', { roomCode, numGroups, playersPerGroup, groupNames: rooms[roomCode].groupNames });
        console.log(`🏠 Room ${roomCode} created with ${numGroups} groups, ${playersPerGroup} players each`);
    });

    // Player joins room
    socket.on('joinRoom', (data) => {
        const { roomCode, playerName } = data;
        if (!rooms[roomCode]) {
            socket.emit('errorMsg', '❌ Room not found');
            return;
        }
        
        const room = rooms[roomCode];
        socket.join(roomCode);
        socket.roomCode = roomCode;
        
        // Add player to unassigned list
        room.players[socket.id] = {
            name: playerName,
            groupNumber: null // Not assigned yet
        };
        
        socket.emit('joined', playerName);
        
        // Send updated player list to host
        updateHostPlayers(roomCode);
        
        console.log(`👥 ${playerName} (${socket.id}) joined room ${roomCode}`);
    });

    // Host assigns player to group
    socket.on('assignPlayer', (data) => {
        const { playerId, groupNumber } = data;
        const room = rooms[socket.roomCode];
        if (!room || room.hostId !== socket.id) return;
        
        const player = room.players[playerId];
        if (!player) return;
        
        // Remove from old group if assigned
        if (player.groupNumber !== null) {
            const oldGroup = room.groups[player.groupNumber];
            const idx = oldGroup.indexOf(playerId);
            if (idx > -1) oldGroup.splice(idx, 1);
        }
        
        // Assign to new group (or set to null for unassigned)
        player.groupNumber = groupNumber;
        if (groupNumber !== null) {
            room.groups[groupNumber].push(playerId);
        }
        
        // Notify the player
        io.to(playerId).emit('assignedToGroup', groupNumber);
        
        // Reset buzzers automatically
        room.buzzed = false;
        room.firstBuzzer = null;
        io.to(socket.roomCode).emit('resetBuzz');
        
        // Update host
        updateHostPlayers(socket.roomCode);
        
        console.log(`📋 ${player.name} ${groupNumber !== null ? 'assigned to Group ' + groupNumber : 'removed from group'} in ${socket.roomCode}`);
        console.log(`🔄 Buzzers auto-reset due to player assignment change`);
    });

    // Player buzzes
    socket.on('buzz', () => {
        const room = rooms[socket.roomCode];
        if (!room || room.buzzed) return;
        
        const player = room.players[socket.id];
        if (!player || player.groupNumber === null) return; // Must be assigned to a group
        
        room.buzzed = true;
        room.firstBuzzer = {
            playerId: socket.id,
            playerName: player.name,
            groupNumber: player.groupNumber,
            groupName: room.groupNames[player.groupNumber]
        };
        
        console.log(`🔔 ${player.name} (Group ${player.groupNumber}) buzzed first in ${socket.roomCode}`);
        
        // Notify everyone
        io.to(socket.roomCode).emit('firstBuzz', room.firstBuzzer);
    });

    // Host resets the buzzers
    socket.on('resetBuzzers', () => {
        const room = rooms[socket.roomCode];
        if (!room || room.hostId !== socket.id) return;
        
        room.buzzed = false;
        room.firstBuzzer = null;
        io.to(socket.roomCode).emit('resetBuzz');
        console.log(`🔄 Room ${socket.roomCode} reset by host`);
    });

    socket.on('disconnect', () => {
        console.log('❌ Disconnected:', socket.id);
        
        // Remove player from room
        if (socket.roomCode && rooms[socket.roomCode]) {
            const room = rooms[socket.roomCode];
            
            if (room.players[socket.id]) {
                const player = room.players[socket.id];
                
                // Remove from group
                if (player.groupNumber !== null) {
                    const group = room.groups[player.groupNumber];
                    const idx = group.indexOf(socket.id);
                    if (idx > -1) group.splice(idx, 1);
                }
                
                delete room.players[socket.id];
                updateHostPlayers(socket.roomCode);
                console.log(`🚪 ${player.name} left room ${socket.roomCode}`);
            }
            
            // Delete room if host disconnects
            if (socket.id === room.hostId) {
                delete rooms[socket.roomCode];
                console.log(`🗑️ Room ${socket.roomCode} deleted (host left)`);
            }
        }
    });
});

function updateHostPlayers(roomCode) {
    const room = rooms[roomCode];
    if (!room) return;
    
    const playerList = Object.keys(room.players).map(id => ({
        playerId: id,
        playerName: room.players[id].name,
        groupNumber: room.players[id].groupNumber
    }));
    
    io.to(room.hostId).emit('updatePlayers', { players: playerList, groupNames: room.groupNames });
}

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));