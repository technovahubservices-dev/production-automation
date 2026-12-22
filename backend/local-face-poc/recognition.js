'use strict';

function validDescriptor(value) {
  return Array.isArray(value) && value.length === 128 && value.every(Number.isFinite);
}

function euclideanDistance(a, b) {
  if (!validDescriptor(a) || !validDescriptor(b)) throw new TypeError('Invalid face descriptor.');
  let squared = 0;
  for (let index = 0; index < 128; index += 1) {
    const delta = a[index] - b[index];
    squared += delta * delta;
  }
  return Math.sqrt(squared);
}

function matchDescriptor(candidate, enrolled, threshold = 0.48) {
  const distance = euclideanDistance(candidate, enrolled);
  return { matched: distance <= threshold, distance };
}

module.exports = { euclideanDistance, matchDescriptor, validDescriptor };
