const { createAdapter } = require("@socket.io/mongo-adapter");

async function configureSocketAdapter(io, db, selection = "memory") {
  if (selection === "memory") return;
  if (selection !== "mongo") throw new Error("SOCKET_ADAPTER must be memory or mongo.");
  const hello = await db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") {
    throw new Error("The MongoDB Socket.IO adapter requires a replica set or sharded cluster.");
  }
  const events = db.collection("socket_events");
  await events.createIndex({ createdAt: 1 }, { expireAfterSeconds: 300 });
  io.adapter(createAdapter(events, { addCreatedAtField: true }));
}

module.exports = configureSocketAdapter;
