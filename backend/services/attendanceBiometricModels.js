// SecureVerify collection names and descriptor/credential formats are preserved.
function attendanceBiometricModels(connection) {
  const { Schema } = connection.base;
  const credential = new Schema({
    credentialID: { type: String, required: true, unique: true },
    publicKey: { type: Buffer, required: true },
    counter: { type: Number, default: 0 },
    transports: [String],
    format: String,
  }, { _id: false });
  const employee = new Schema({
    employeeId: { type: String, required: true, unique: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    faceDescriptor: { type: [Number], required: true },
    credentials: { type: [credential], default: [] },
    starlitWorkerId: String,
    enrollmentRevision: String,
    attendanceSequence: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now },
  });
  employee.index({ starlitWorkerId: 1 }, { unique: true, partialFilterExpression: { starlitWorkerId: { $type: 'string' } } });

  const verification = new Schema({
    _id: String,
    accountId: String,
    operatorSession: String,
    workerId: String,
    employeeId: { type: String, required: true },
    action: { type: String, enum: ['CHECK_IN', 'CHECK_OUT', 'VERIFY'], required: true },
    purpose: { type: String, enum: ['starlit-register', 'starlit-authenticate'], required: true },
    stage: { type: String, enum: ['challenge', 'face', 'processing', 'failed', 'complete'], required: true },
    challenge: String,
    expiresAt: Date,
    purgeAt: Date,
    event: Schema.Types.Mixed,
    delivery: { type: String, enum: ['pending', 'delivered', 'rejected', 'disabled'] },
    deliveryResult: Schema.Types.Mixed,
    attempts: { type: Number, default: 0 },
    nextAttemptAt: Date,
    lastError: String,
  }, { timestamps: true });
  verification.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
  verification.index({ delivery: 1, 'event.workerId': 1, 'event.sequence': 1 });

  const operator = new Schema({ _id: String, lastUsedAt: Date, expiresAt: Date });
  operator.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

  return {
    AttendanceOperator: connection.model('AttendanceOperator', operator),
    Employee: connection.model('Employee', employee),
    VerificationSession: connection.model('VerificationSession', verification),
    DeliveryLease: connection.model('DeliveryLease', new Schema({ _id: String, owner: String, until: Date })),
    AuditLog: connection.model('AuditLog', new Schema({
      employeeId: String, eventId: String, accountId: String, result: { type: String, enum: ['GRANTED', 'DENIED'] },
      reason: String, createdAt: { type: Date, default: Date.now },
    })),
  };
}

module.exports = { attendanceBiometricModels };
