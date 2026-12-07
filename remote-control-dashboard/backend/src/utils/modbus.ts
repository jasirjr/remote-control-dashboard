export function calculateModbusCRC16(hexString: string): string {
  if (hexString.length % 2 !== 0) {
    hexString = hexString.slice(0, -1) + '0' + hexString.slice(-1);
  }
  let crc = 0xFFFF;
  for (let i = 0; i < hexString.length; i += 2) {
    const byte = parseInt(hexString.substring(i, i + 2), 16);
    crc ^= byte;
    for (let j = 0; j < 8; j++) {
      if (crc & 0x0001) {
        crc = (crc >> 1) ^ 0xA001;
      } else {
        crc >>= 1;
      }
    }
  }
  const lowByte = crc & 0xFF;
  const highByte = (crc >> 8) & 0xFF;
  const hexLow = lowByte.toString(16).padStart(2, '0').toUpperCase();
  const hexHigh = highByte.toString(16).padStart(2, '0').toUpperCase();
  return hexLow + hexHigh;
}