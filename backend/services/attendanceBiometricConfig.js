function attendanceBiometricConfig(env) {
  const uri = env.BIOMETRIC_MONGO_URI;
  if (env.BIOMETRIC_INTEGRATION_ENABLED !== 'true' || !uri) return null;

  const production = env.NODE_ENV === 'production';
  const rpID = env.BIOMETRIC_RP_ID || (production ? 'technovahub.in' : 'localhost');
  const configured = env.BIOMETRIC_ORIGINS || (production
    ? 'https://technovahub.in,https://www.technovahub.in'
    : 'http://localhost:5173');
  const origins = [...new Set(configured.split(',').map(origin => origin.trim()))];
  for (const origin of origins) {
    const url = new URL(origin);
    const validProtocol = url.protocol === 'https:' || (!production && url.protocol === 'http:' && url.hostname === 'localhost');
    if (!validProtocol || url.origin !== origin || !(url.hostname === rpID || url.hostname.endsWith(`.${rpID}`))) {
      throw new Error('BIOMETRIC_ORIGINS must contain exact permitted frontend origins for BIOMETRIC_RP_ID.');
    }
  }
  return { uri, origins, rpID, rpName: env.BIOMETRIC_RP_NAME || 'SecureVerify' };
}

module.exports = { attendanceBiometricConfig };
