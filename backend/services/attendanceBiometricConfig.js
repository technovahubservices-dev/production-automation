function attendanceBiometricConfig(env) {
  const uri = env.BIOMETRIC_MONGO_URI;
  if (env.BIOMETRIC_INTEGRATION_ENABLED !== 'true' || !uri) return null;

  return { uri };
}

module.exports = { attendanceBiometricConfig };
