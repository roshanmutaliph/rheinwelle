// Platzhalter für Node-Module (UDP/TCP-Empfänger), die es im Browser nicht gibt.
export default {};
export const createSocket = () => { throw new Error('Im Browser nicht verfügbar'); };
export const connect = createSocket;
export const createConnection = createSocket;
