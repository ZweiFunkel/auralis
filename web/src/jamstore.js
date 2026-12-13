import { create } from 'zustand';

// Jam state lives here so connect.js (device mirroring) and jam.js can both read it without importing each other
export const useJam = create(() => ({ code: null, host: false, hostName: '', members: [] }));
