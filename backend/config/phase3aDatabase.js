function phase3aDatabaseOptions(env) {
  const password = env.TECHNOVAHUB_STARLIT_MONGO_PASSWORD;
  if (!/^[a-f0-9]{64}$/.test(password || "")) {
    throw new Error("Configure the isolated Phase 3A Starlit MongoDB password.");
  }
  return {
    uri: "mongodb://127.0.0.1:27019/starlit_phase3a?replicaSet=technovahub-control-local&directConnection=true",
    options: { auth: { username: "starlit_phase3a", password }, authSource: "starlit_phase3a", serverSelectionTimeoutMS: 3000 },
  };
}

module.exports = { phase3aDatabaseOptions };
