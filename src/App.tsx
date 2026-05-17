/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useCallback, useMemo, useEffect, FormEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Trophy, RefreshCcw, User, CheckCircle2, AlertCircle, LogIn, Users, PlusCircle, ArrowRight } from 'lucide-react';
import { auth, db, signInWithGoogle } from './lib/firebase';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import questionsData from './data/questions.json';
import { 
  doc, 
  setDoc, 
  updateDoc, 
  onSnapshot, 
  collection, 
  query, 
  where, 
  getDocs,
  serverTimestamp,
  arrayUnion,
  increment
} from 'firebase/firestore';

interface Respuesta {
  texto: string;
  puntos: number;
}

interface Pregunta {
  pregunta: string;
  respuestas: Respuesta[];
}

interface RoomData {
  code: string;
  hostId: string;
  status: 'waiting' | 'playing' | 'finished';
  phase: 'faceoff' | 'main';
  buzzerWinner: string | null;
  currentRound: number;
  team1Score: number;
  team2Score: number;
  roundPool: number;
  strikes: number;
  revealedIndices: number[];
  updatedAt: any;
  turnStartedAt: any;
  members: string[];
  currentTeam: 1 | 2;
  isStealAttempt: boolean;
  team1Draft?: string;
  team2Draft?: string;
}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: any;
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const QUESTIONS: Pregunta[] = questionsData;

interface FaceOffProps {
  question: string;
  onBuzz: () => void | Promise<void>;
  winnerId: string | null;
  userId: string;
}

function FaceOffOverlay({ question, onBuzz, winnerId, userId }: FaceOffProps) {
  const words = question.split(" ");
  const [fullyRevealed, setFullyRevealed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setFullyRevealed(true);
    }, words.length * 300 + 200); // 300ms per word + buffer
    return () => clearTimeout(timer);
  }, [words.length]);
  
  return (
    <div className="fixed inset-0 z-50 bg-game-bg/95 flex flex-col items-center justify-center p-8 backdrop-blur-sm">
      <div className="max-w-3xl w-full text-center mb-12">
        <h3 className="text-game-accent uppercase font-black tracking-widest mb-6 opacity-50">Pregunta de la Ronda</h3>
        <div className="text-3xl md:text-5xl font-black leading-tight">
          {words.map((word, i) => (
            <motion.span
              key={i}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.3, duration: 0.5 }}
              className="inline-block mr-3"
            >
              {word}
            </motion.span>
          ))}
        </div>
      </div>

      {!winnerId ? (
        <motion.button
          whileHover={fullyRevealed ? { scale: 1.05 } : {}}
          whileTap={fullyRevealed ? { scale: 0.95 } : {}}
          onClick={() => fullyRevealed && onBuzz()}
          disabled={!fullyRevealed}
          className={`w-64 h-64 rounded-full border-[12px] shadow-lg flex flex-col items-center justify-center text-white p-4 group relative overflow-hidden transition-all duration-500 ${
            fullyRevealed 
              ? 'bg-game-danger border-white shadow-[0_0_50px_rgba(239,68,68,0.5)] cursor-pointer' 
              : 'bg-gray-800 border-gray-700 opacity-50 cursor-not-allowed'
          }`}
        >
          {fullyRevealed && <div className="absolute inset-0 bg-white/20 translate-y-full group-hover:translate-y-0 transition-transform duration-500" />}
          <LogIn size={64} className={`mb-4 relative z-10 ${!fullyRevealed ? 'animate-pulse' : ''}`} />
          <span className="text-2xl font-black relative z-10 leading-none">
            {fullyRevealed ? '¡LO TENGO!' : 'ESCUCHA...'}
          </span>
        </motion.button>
      ) : (
        <motion.div 
          initial={{ scale: 0.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="text-center"
        >
          <div className={`text-4xl font-black p-8 rounded-3xl border-4 ${winnerId === userId ? 'border-game-success text-game-success' : 'border-gray-600 text-gray-500'}`}>
            {winnerId === userId ? "¡TU TURNO!" : "EL OTRO GANÓ EL TURNO"}
          </div>
          <div className="mt-4 text-gray-400 font-medium animate-pulse">Iniciando ronda...</div>
        </motion.div>
      )}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [room, setRoom] = useState<RoomData | null>(null);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [roomCodeInput, setRoomCodeInput] = useState("");
  const [isJoining, setIsJoining] = useState(false);

  // Local state for UI feedback
  const [guess, setGuess] = useState("");
  const [showStrikeOverlay, setShowStrikeOverlay] = useState(false);
  const [timeLeft, setTimeLeft] = useState(20);
  const [serverOffset, setServerOffset] = useState(0);

  // Auth Listener
  useEffect(() => {
    return onAuthStateChanged(auth, (u) => {
      setUser(u);
      setLoading(false);
    });
  }, []);

  // Room Listener
  useEffect(() => {
    if (!roomId) return;
    const unsub = onSnapshot(doc(db, 'rooms', roomId), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data() as RoomData;
        
        // Estimate clock drift if the update is from the server
        if (!docSnap.metadata.hasPendingWrites && data.updatedAt) {
          const serverTime = (data.updatedAt as any).toMillis();
          const localTime = Date.now();
          setServerOffset(serverTime - localTime);
        }
        
        setRoom(data);
      } else {
        setRoom(null);
        setRoomId(null);
      }
    });
    return unsub;
  }, [roomId]);

  const createRoom = async () => {
    if (!user) return;
    setLoading(true);
    const code = Math.random().toString(36).substring(2, 8).toUpperCase();
    const newRoomId = `${user.uid}_${Date.now()}`;
    const initialData: RoomData = {
      code,
      hostId: user.uid,
      status: 'waiting',
      phase: 'faceoff',
      buzzerWinner: null,
      currentRound: 0,
      team1Score: 0,
      team2Score: 0,
      roundPool: 0,
      strikes: 0,
      revealedIndices: [],
      updatedAt: serverTimestamp(),
      turnStartedAt: serverTimestamp(),
      members: [user.uid],
      currentTeam: 1,
      isStealAttempt: false,
      team1Draft: "",
      team2Draft: ""
    };

    try {
      await setDoc(doc(db, 'rooms', newRoomId), initialData);
      setRoomId(newRoomId);
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, `rooms/${newRoomId}`);
    } finally {
      setLoading(false);
    }
  };

  const joinRoom = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!user || !roomCodeInput.trim()) return;
    setIsJoining(true);
    try {
      const q = query(collection(db, 'rooms'), where('code', '==', roomCodeInput.trim().toUpperCase()));
      const snap = await getDocs(q);
      if (snap.empty) {
        alert("Sala no encontrada");
      } else {
        const roomDoc = snap.docs[0];
        const rData = roomDoc.data() as RoomData;
        if (!rData.members.includes(user.uid)) {
          await updateDoc(doc(db, 'rooms', roomDoc.id), {
            members: arrayUnion(user.uid),
            updatedAt: serverTimestamp()
          });
        }
        setRoomId(roomDoc.id);
      }
    } catch (e) {
      handleFirestoreError(e, OperationType.GET, 'rooms');
    } finally {
      setIsJoining(false);
    }
  };

  const getRoomOffset = (code: string) => {
    let offset = 0;
    for (let i = 0; i < code.length; i++) {
      offset += code.charCodeAt(i);
    }
    return offset;
  };

  const currentQuestion = room 
    ? QUESTIONS[(room.currentRound + getRoomOffset(room.code)) % QUESTIONS.length] 
    : QUESTIONS[0];

  const normalize = (str: string) =>
    str.toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]/g, "")
      .trim();

  const handleGuess = useCallback(async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!guess.trim() || !room || !roomId) return;

    // Check if it's the correct player's turn
    const userTeam = room.members[0] === user.uid ? 1 : 2;
    if (userTeam !== room.currentTeam) {
      alert("No es tu turno");
      return;
    }

    const normalizedGuess = normalize(guess);
    const foundIndex = currentQuestion.respuestas.findIndex((resp, idx) => {
      if (room.revealedIndices.includes(idx)) return false;
      const options = resp.texto.split('/').map(normalize);
      return options.some(opt => normalizedGuess.includes(opt) || opt.includes(normalizedGuess));
    });

    try {
      if (foundIndex !== -1) {
        // Correct answer
        const newRevealed = [...room.revealedIndices, foundIndex];
        const newPool = room.roundPool + currentQuestion.respuestas[foundIndex].puntos;
        
        if (room.isStealAttempt) {
          // Successful steal! Assign all points to the stealing team and end round
          const allIndices = currentQuestion.respuestas.map((_, i) => i);
          const update: any = {
            revealedIndices: allIndices,
            roundPool: 0,
            isStealAttempt: false,
            strikes: 0,
            updatedAt: serverTimestamp(),
            turnStartedAt: serverTimestamp()
          };
          if (room.currentTeam === 1) update.team1Score = increment(newPool);
          else update.team2Score = increment(newPool);
          
          await updateDoc(doc(db, 'rooms', roomId), update);
          setTimeout(() => nextRound(), 3500); // More time to see the board
        } else {
          // Normal correct guess
          const allRevealed = newRevealed.length === currentQuestion.respuestas.length;
          const update: any = {
            revealedIndices: newRevealed,
            roundPool: increment(currentQuestion.respuestas[foundIndex].puntos),
            updatedAt: serverTimestamp(),
            turnStartedAt: serverTimestamp()
          };
          
          if (allRevealed) {
            // Board cleared! Assign points and move on
            update.roundPool = 0;
            if (room.currentTeam === 1) update.team1Score = increment(newPool);
            else update.team2Score = increment(newPool);
            await updateDoc(doc(db, 'rooms', roomId), update);
            setTimeout(() => nextRound(), 2500);
          } else {
            await updateDoc(doc(db, 'rooms', roomId), update);
          }
        }
      } else {
        // Incorrect answer
        if (room.isStealAttempt) {
          // Failed steal! Original team keeps the points
          const originalTeam = room.currentTeam === 1 ? 2 : 1;
          const allIndices = currentQuestion.respuestas.map((_, i) => i);
          const update: any = {
            revealedIndices: allIndices,
            roundPool: 0,
            isStealAttempt: false,
            updatedAt: serverTimestamp(),
            turnStartedAt: serverTimestamp()
          };
          if (originalTeam === 1) update.team1Score = increment(room.roundPool);
          else update.team2Score = increment(room.roundPool);
          
          await updateDoc(doc(db, 'rooms', roomId), update);
          setShowStrikeOverlay(true);
          setTimeout(() => {
            setShowStrikeOverlay(false);
            nextRound();
          }, 3500);
        } else {
          const newStrikes = room.strikes + 1;
          if (newStrikes >= 3) {
            // Three strikes! Trigger steal attempt for other team
            await updateDoc(doc(db, 'rooms', roomId), {
              strikes: 3,
              currentTeam: room.currentTeam === 1 ? 2 : 1,
              isStealAttempt: true,
              updatedAt: serverTimestamp(),
              turnStartedAt: serverTimestamp()
            });
          } else {
            await updateDoc(doc(db, 'rooms', roomId), {
              strikes: increment(1),
              updatedAt: serverTimestamp(),
              turnStartedAt: serverTimestamp()
            });
          }
          setShowStrikeOverlay(true);
          setTimeout(() => setShowStrikeOverlay(false), 1500);
        }
      }
    } catch (error) {
       handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomId}`);
    }
    setGuess("");
    // Clear draft on submit
    if (user && roomId) {
      const userTeam = room.members[0] === user.uid ? 1 : 2;
      updateDoc(doc(db, 'rooms', roomId), {
        [userTeam === 1 ? 'team1Draft' : 'team2Draft']: "",
        updatedAt: serverTimestamp()
      }).catch(console.error);
    }
  }, [guess, room, roomId, currentQuestion, user]);

  const nextRound = useCallback(async () => {
    if (!room || !roomId) return;
    try {
      if (room.currentRound < QUESTIONS.length - 1) {
        await updateDoc(doc(db, 'rooms', roomId), {
          currentRound: increment(1),
          phase: 'faceoff',
          buzzerWinner: null,
          isStealAttempt: false,
          strikes: 0,
          revealedIndices: [],
          roundPool: 0,
          team1Draft: "",
          team2Draft: "",
          updatedAt: serverTimestamp(),
          turnStartedAt: serverTimestamp()
        });
      } else {
        await updateDoc(doc(db, 'rooms', roomId), {
          status: 'finished',
          updatedAt: serverTimestamp(),
          turnStartedAt: serverTimestamp()
        });
      }
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `rooms/${roomId}`);
    }
  }, [room, roomId]);

  const addStrike = useCallback(async () => {
    if (room && room.strikes < 3 && roomId) {
      const newStrikes = room.strikes + 1;
      try {
        if (newStrikes >= 3 && !room.isStealAttempt) {
          await updateDoc(doc(db, 'rooms', roomId), {
            strikes: 3,
            currentTeam: room.currentTeam === 1 ? 2 : 1,
            isStealAttempt: true,
            updatedAt: serverTimestamp(),
            turnStartedAt: serverTimestamp()
          });
        } else if (room.isStealAttempt) {
          // Failed steal via manual strike or timeout
          const originalTeam = room.currentTeam === 1 ? 2 : 1;
          const allIndices = currentQuestion.respuestas.map((_, i) => i);
          const update: any = {
            revealedIndices: allIndices,
            roundPool: 0,
            isStealAttempt: false,
            updatedAt: serverTimestamp(),
            turnStartedAt: serverTimestamp()
          };
          if (originalTeam === 1) update.team1Score = increment(room.roundPool);
          else update.team2Score = increment(room.roundPool);
          
          await updateDoc(doc(db, 'rooms', roomId), update);
          setShowStrikeOverlay(true);
          setTimeout(() => {
            setShowStrikeOverlay(false);
            nextRound();
          }, 3500);
        } else {
          await updateDoc(doc(db, 'rooms', roomId), {
            strikes: increment(1),
            updatedAt: serverTimestamp(),
            turnStartedAt: serverTimestamp()
          });
        }
        setShowStrikeOverlay(true);
        setTimeout(() => setShowStrikeOverlay(false), 1500);
      } catch (e) {
        handleFirestoreError(e, OperationType.UPDATE, `rooms/${roomId}`);
      }
    }
  }, [room, roomId, nextRound]);

  const assignPoints = useCallback(async (team: 1 | 2) => {
    if (!room || !roomId || room.roundPool === 0) return;
    try {
      const update: any = {
        roundPool: 0,
        updatedAt: serverTimestamp()
      };
      if (team === 1) update.team1Score = increment(room.roundPool);
      else update.team2Score = increment(room.roundPool);

      await updateDoc(doc(db, 'rooms', roomId), update);
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `rooms/${roomId}`);
    }
  }, [room, roomId]);

  const resetGame = useCallback(async () => {
    if (!room || !roomId) return;
    try {
      await updateDoc(doc(db, 'rooms', roomId), {
        currentRound: 0,
        currentTeam: 1,
        phase: 'faceoff',
        buzzerWinner: null,
        isStealAttempt: false,
        team1Score: 0,
        team2Score: 0,
        roundPool: 0,
        strikes: 0,
        revealedIndices: [],
        status: 'playing',
        updatedAt: serverTimestamp(),
        turnStartedAt: serverTimestamp()
      });
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `rooms/${roomId}`);
    }
  }, [room, roomId]);

  const startGame = useCallback(async () => {
    if (!room || !roomId || room.members.length < 2) return;
    try {
      await updateDoc(doc(db, 'rooms', roomId), {
        status: 'playing',
        phase: 'faceoff',
        buzzerWinner: null,
        updatedAt: serverTimestamp(),
        turnStartedAt: serverTimestamp()
      });
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `rooms/${roomId}`);
    }
  }, [room, roomId]);

  const handleBuzzer = async () => {
    if (!room || !roomId || !user || room.phase !== 'faceoff' || room.buzzerWinner) return;
    
    const userTeam = room.members[0] === user.uid ? 1 : 2;
    try {
      await updateDoc(doc(db, 'rooms', roomId), {
        buzzerWinner: user.uid,
        currentTeam: userTeam,
        updatedAt: serverTimestamp(),
        turnStartedAt: serverTimestamp()
      });
    } catch (e) {
      console.error("Buzzer collision or error", e);
    }
  };

  const isHost = room?.hostId === user?.uid;

  // Sync Draft Guess
  useEffect(() => {
    if (!user || !roomId || !room || room.status !== 'playing') return;
    
    const userTeam = room.members[0] === user.uid ? 1 : 2;
    const isOurTurn = room.currentTeam === userTeam;
    
    if (!isOurTurn) return;

    const timeout = setTimeout(() => {
      updateDoc(doc(db, 'rooms', roomId), {
        [userTeam === 1 ? 'team1Draft' : 'team2Draft']: guess,
        updatedAt: serverTimestamp()
      }).catch(console.error);
    }, 300);

    return () => clearTimeout(timeout);
  }, [guess, user, roomId, room?.status, room?.currentTeam, room?.members]);

  // Timer Effect
  useEffect(() => {
    if (room?.status !== 'playing' || room?.phase !== 'main') {
      setTimeLeft(20);
      return;
    }

    const startTimestamp = room.turnStartedAt?.toMillis 
      ? room.turnStartedAt.toMillis() 
      : (room.turnStartedAt?.seconds ? room.turnStartedAt.seconds * 1000 : null);
    
    if (!startTimestamp) {
      setTimeLeft(20);
      return;
    }

    const updateTimer = () => {
      const now = Date.now() + serverOffset;
      const elapsed = Math.floor((now - startTimestamp) / 1000);
      // Cap at 20 to avoid showing > 20 if local clock is behind server clock
      // and min at 0
      const remaining = Math.min(20, Math.max(0, 20 - elapsed));
      
      setTimeLeft(remaining);

      if (remaining === 0 && isHost) {
        addStrike();
      }
    };

    updateTimer();
    const interval = setInterval(updateTimer, 500);

    return () => clearInterval(interval);
  }, [room?.status, room?.phase, room?.turnStartedAt, isHost, roomId, addStrike, serverOffset]);

  // Faceoff auto-transition
  useEffect(() => {
    if (isHost && room?.phase === 'faceoff' && room?.buzzerWinner) {
      const timer = setTimeout(async () => {
        if (!roomId) return;
        try {
          await updateDoc(doc(db, 'rooms', roomId), {
            phase: 'main',
            updatedAt: serverTimestamp(),
            turnStartedAt: serverTimestamp()
          });
        } catch (e) {
          console.error("Error transitioning faceoff", e);
        }
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [isHost, room?.phase, room?.buzzerWinner, roomId]);

  const exitRoom = () => {
    setRoomId(null);
    setRoom(null);
  };

  // UI States
  if (loading) {
    return (
      <div className="min-h-screen bg-game-bg flex items-center justify-center">
        <RefreshCcw className="animate-spin text-game-accent" size={48} />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-game-bg flex items-center justify-center p-6">
        <motion.div 
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="bg-game-panel border-4 border-game-accent p-12 rounded-[3rem] max-w-lg w-full text-center shadow-glow"
        >
          <div className="w-24 h-24 bg-game-accent/10 rounded-full flex items-center justify-center mx-auto mb-8 border-4 border-game-accent shadow-[0_0_20px_rgba(250,204,21,0.2)]">
            <Trophy size={48} className="text-game-accent" />
          </div>
          <h1 className="text-4xl font-black text-white mb-2 uppercase italic">100 Latinos Dicen</h1>
          <p className="text-blue-200/60 mb-10 font-medium tracking-wide prose mx-auto">Inicia sesión con Google para jugar con tus amigos en tiempo real.</p>
          <button 
            onClick={() => signInWithGoogle()}
            className="w-full bg-game-accent hover:brightness-110 text-black font-black py-5 rounded-2xl text-xl shadow-lg transition-all active:scale-95 flex items-center justify-center gap-4 hover:shadow-[0_0_30px_rgba(250,204,21,0.3)]"
          >
            <LogIn size={24} /> ENTRAR CON GOOGLE
          </button>
        </motion.div>
      </div>
    );
  }

  const team1Draft = room?.team1Draft || "";
  const team2Draft = room?.team2Draft || "";
  const opponentDraft = room?.members[0] === user?.uid ? team2Draft : team1Draft;
  const ourTeam = room?.members[0] === user?.uid ? 1 : 2;

  if (!roomId) {
    return (
      <div className="min-h-screen bg-game-bg flex items-center justify-center p-6">
        <div className="w-full max-w-4xl grid md:grid-cols-2 gap-8">
          {/* Create Card */}
          <motion.div 
            whileHover={{ y: -5 }}
            className="bg-game-panel border-2 border-game-border p-10 rounded-[2.5rem] flex flex-col items-center text-center shadow-2xl relative overflow-hidden group"
          >
            <div className="absolute inset-0 bg-blue-500/5 group-hover:bg-blue-500/10 transition-colors" />
            <PlusCircle size={48} className="text-game-success mb-6 relative z-10" />
            <h2 className="text-3xl font-black mb-4 relative z-10">CREAR SALA</h2>
            <p className="text-gray-400 mb-8 relative z-10">Sé el anfitrión y guía a tu equipo a la victoria.</p>
            <button 
              onClick={createRoom}
              className="w-full bg-game-success hover:brightness-110 text-white font-black py-4 rounded-xl text-lg shadow-lg transition-all active:scale-95 relative z-10"
            >
              NUEVA SALA
            </button>
          </motion.div>

          {/* Join Card */}
          <motion.div 
            whileHover={{ y: -5 }}
            className="bg-game-panel border-2 border-game-accent/30 p-10 rounded-[2.5rem] flex flex-col items-center text-center shadow-2xl relative overflow-hidden"
          >
             <div className="absolute inset-0 bg-game-accent/5" />
            <Users size={48} className="text-game-accent mb-6 relative z-10" />
            <h2 className="text-3xl font-black mb-4 relative z-10 text-game-accent">UNIRSE</h2>
            <p className="text-gray-400 mb-8 relative z-10">Entra con el código compartido.</p>
            <form onSubmit={joinRoom} className="w-full space-y-3 relative z-10">
              <input 
                type="text" 
                maxLength={6}
                value={roomCodeInput}
                onChange={(e) => setRoomCodeInput(e.target.value.toUpperCase())}
                placeholder="CÓDIGO (6 CARACTERES)"
                className="w-full bg-game-bg border-2 border-game-accent/30 rounded-xl px-4 py-3 text-center text-2xl font-black tracking-widest text-game-accent focus:outline-none focus:border-game-accent placeholder:text-gray-700 placeholder:text-sm uppercase"
              />
              <button 
                type="submit"
                disabled={roomCodeInput.length !== 6 || isJoining}
                className="w-full bg-game-accent hover:brightness-110 disabled:bg-gray-800 text-black font-black py-4 rounded-xl text-lg shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2"
              >
                {isJoining ? "UNIENDO..." : "ENTRAR A CUALQUIERA"} <ArrowRight size={20} />
              </button>
            </form>
          </motion.div>
        </div>
        <div className="fixed top-8 right-8 flex items-center gap-4">
          <div className="text-right hidden sm:block">
            <div className="text-xs font-bold text-gray-500 uppercase tracking-tighter">Conectado como</div>
            <div className="text-sm font-black text-game-accent">{user.displayName}</div>
          </div>
          <img src={user.photoURL || ""} alt="" className="w-10 h-10 rounded-full border-2 border-game-accent shadow-glow" />
        </div>
      </div>
    );
  }

  if (room?.status === 'waiting') {
    return (
      <div className="min-h-screen bg-game-bg flex items-center justify-center p-6">
        <motion.div 
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="bg-game-panel border-4 border-game-accent p-10 rounded-[3rem] max-w-xl w-full text-center shadow-glow"
        >
          <div className="mb-8">
            <h2 className="text-sm font-black text-game-accent uppercase tracking-widest mb-2">Código de la Sala</h2>
            <div className="text-6xl font-black text-white tracking-widest bg-black/40 py-6 rounded-2xl border-2 border-game-accent/20">
              {room.code}
            </div>
          </div>

          <div className="space-y-6 mb-10">
            <h3 className="text-xl font-bold flex items-center justify-center gap-2">
              <Users size={24} className="text-game-success" />
              Jugadores Conectados ({room.members.length})
            </h3>
            <div className="flex flex-wrap justify-center gap-4">
              {room.members.map((m, i) => (
                <div key={m} className="px-4 py-2 bg-white/5 border border-white/10 rounded-full text-sm font-bold flex items-center gap-2">
                  <div className={`w-2 h-2 rounded-full ${i === 0 ? 'bg-game-accent' : 'bg-game-success'}`} />
                  {i === 0 ? 'ANFITRIÓN' : `JUGADOR ${i + 1}`}
                </div>
              ))}
              {room.members.length < 2 && (
                <div className="px-4 py-2 bg-white/5 border border-white/5 border-dashed rounded-full text-sm font-bold opacity-30 animate-pulse">
                  ESPERANDO JUGADOR...
                </div>
              )}
            </div>
          </div>

          {isHost ? (
            <button 
              onClick={startGame}
              disabled={room.members.length < 2}
              className="w-full bg-game-success hover:brightness-110 disabled:bg-gray-800 disabled:text-gray-500 text-white font-black py-5 rounded-2xl text-xl shadow-lg transition-all active:scale-95 flex items-center justify-center gap-4"
            >
              <CheckCircle2 size={24} /> COMENZAR PARTIDA
            </button>
          ) : (
            <div className="bg-blue-500/10 border border-blue-500/30 p-4 rounded-xl text-blue-300 font-bold animate-pulse">
              Esperando a que el anfitrión inicie el juego...
            </div>
          )}
          
          <button onClick={exitRoom} className="mt-6 text-gray-500 hover:text-white transition-colors text-sm font-bold flex items-center justify-center gap-2 mx-auto">
            <X size={16} /> ABANDONAR SALA
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-game-bg text-game-text font-sans selection:bg-game-accent/30 overflow-x-hidden flex flex-col">
      <div className="flex-1 w-full max-w-7xl mx-auto px-4 md:px-6 py-2 md:py-4 flex flex-col gap-2 md:gap-4 overflow-hidden">
        {/* Top Info Bar */}
        <div className="flex justify-between items-center bg-black/20 p-2 md:p-3 rounded-xl border border-white/5">
          <div className="flex items-center gap-2 md:gap-3">
             <button onClick={exitRoom} className="text-gray-500 hover:text-white transition-colors">
               <RefreshCcw size={14} className="md:w-4 md:h-4" />
             </button>
             <div className="text-[10px] md:text-xs font-bold px-2 md:px-3 py-0.5 md:py-1 bg-game-accent/20 text-game-accent rounded-full border border-game-accent/30">
               SALA: <span className="font-black">{room?.code}</span>
             </div>
          </div>
          <div className="flex items-center gap-2">
            <Users size={14} className="text-blue-400 md:w-4 md:h-4" />
            <span className="text-[10px] md:text-xs font-black text-blue-400">{room?.members.length}</span>
          </div>
        </div>

        {room?.status === 'playing' && room?.phase === 'faceoff' && (
          <AnimatePresence mode="wait">
            <motion.div 
              key={`faceoff-${room.currentRound}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <FaceOffOverlay 
                question={currentQuestion.pregunta}
                onBuzz={handleBuzzer}
                winnerId={room.buzzerWinner}
                userId={user?.uid || ""}
              />
            </motion.div>
          </AnimatePresence>
        )}

        {/* Header */}
        <header className="flex justify-between items-center border-b-2 border-game-accent pb-2 md:pb-4 gap-2 md:gap-4">
          <div className={`bg-game-panel border-2 ${room?.currentTeam === 1 ? 'border-game-success shadow-[0_0_15px_rgba(59,130,246,0.3)]' : 'border-game-border'} rounded-lg w-20 md:w-44 text-center p-1 md:p-3 transition-all`}>
            <div className="text-[8px] md:text-[10px] uppercase font-black md:tracking-[0.2em] opacity-60 mb-0 md:mb-1 flex items-center justify-center gap-1">
              {room?.currentTeam === 1 && <div className="w-1.5 h-1.5 md:w-2 md:h-2 bg-game-success rounded-full animate-pulse" />}
              EQ 1
            </div>
            <div className="text-2xl md:text-5xl font-black text-game-accent font-mono leading-none">{room?.team1Score}</div>
          </div>

          <div className="text-center flex-1 flex flex-col items-center">
            <h1 className="text-lg md:text-5xl font-black text-game-accent uppercase md:tracking-wider [text-shadow:0_0_15px_rgba(250,204,21,0.4)] md:mb-2 leading-none mb-1">
              100 Latinos
            </h1>
            <div className="flex items-center gap-2 md:gap-4">
              <div className="inline-block bg-[#1f2937] border-2 border-game-accent px-3 md:px-8 py-1 md:py-2 rounded-full shadow-glow">
                <span className="text-sm md:text-2xl font-black text-game-accent">{room?.roundPool} PTS</span>
              </div>
              
              {room?.phase === 'main' && (
                <div className="flex flex-col items-center">
                  <span className="text-[6px] md:text-[8px] font-black uppercase text-gray-500">Tiempo</span>
                  <div className="relative w-10 h-10 md:w-16 md:h-16 flex items-center justify-center">
                    <svg className="w-full h-full -rotate-90" viewBox="0 0 64 64">
                      <circle
                        cx="32"
                        cy="32"
                        r="28"
                        fill="transparent"
                        stroke="currentColor"
                        strokeWidth="4"
                        className="text-white/10"
                      />
                      <motion.circle
                        cx="32"
                        cy="32"
                        r="28"
                        fill="transparent"
                        stroke="currentColor"
                        strokeWidth="4"
                        strokeDasharray={175.9}
                        initial={{ strokeDashoffset: 0 }}
                        animate={{ strokeDashoffset: 175.9 * (1 - timeLeft / 20) }}
                        transition={{ duration: 1, ease: "linear" }}
                        className={timeLeft <= 5 ? 'text-game-danger' : 'text-game-success'}
                      />
                    </svg>
                    <div className={`absolute inset-0 flex items-center justify-center font-black text-sm md:text-2xl transition-all ${
                      timeLeft <= 5 ? 'text-game-danger animate-pulse' : 'text-game-success'
                    }`}>
                      {timeLeft}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className={`bg-game-panel border-2 ${room?.currentTeam === 2 ? 'border-game-success shadow-[0_0_15px_rgba(59,130,246,0.3)]' : 'border-game-border'} rounded-lg w-20 md:w-44 text-center p-1 md:p-3 transition-all`}>
            <div className="text-[8px] md:text-[10px] uppercase font-black md:tracking-[0.2em] opacity-60 mb-0 md:mb-1 flex items-center justify-center gap-1">
              {room?.currentTeam === 2 && <div className="w-1.5 h-1.5 md:w-2 md:h-2 bg-game-success rounded-full animate-pulse" />}
              EQ 2
            </div>
            <div className="text-2xl md:text-5xl font-black text-game-accent font-mono leading-none">{room?.team2Score}</div>
          </div>
        </header>

        {/* Main Content Layout */}
        <main className="flex flex-col lg:flex-row gap-2 md:gap-6 flex-1 overflow-hidden">
          {/* Board Section */}
          <div className="flex-[3] grid grid-cols-2 lg:grid-cols-2 grid-rows-4 gap-2 md:gap-3 overflow-y-auto no-scrollbar py-1">
            {currentQuestion.respuestas.map((resp, idx) => (
              <AnswerCard 
                key={`${room?.currentRound}-${idx}`}
                index={idx + 1}
                text={resp.texto}
                points={resp.puntos}
                revealed={room?.revealedIndices.includes(idx) ?? false}
              />
            ))}
            {Array.from({ length: Math.max(0, 8 - currentQuestion.respuestas.length) }).map((_, i) => (
              <div key={`empty-${i}`} className="h-[45px] md:h-[75px] bg-game-panel border-2 border-game-border rounded-sm opacity-50" />
            ))}
          </div>

          {/* Side Section */}
          <div className="flex-none lg:flex-1 flex flex-row lg:flex-col gap-2 md:gap-4 lg:min-w-[250px]">
            <div className="flex-1 bg-game-panel border border-game-border border-l-4 border-l-game-success p-2 md:p-5 rounded-lg flex items-center justify-center text-center shadow-md">
              <h2 className="text-[10px] md:text-lg font-medium italic opacity-90 leading-snug">
                "{currentQuestion.pregunta}"
              </h2>
            </div>

            <div className="flex-1 bg-black/40 border-2 border-game-danger rounded-lg flex flex-col items-center justify-center gap-1 md:gap-4 p-2 md:py-8 shadow-inner">
              <div className="text-[6px] md:text-[10px] font-black tracking-[0.3em] text-game-danger uppercase">Strikes</div>
              <div className="flex gap-2 md:gap-4">
                {[1, 2, 3].map(i => (
                  <span 
                    key={i}
                    className={`text-2xl md:text-6xl font-black leading-none transition-all duration-300 ${
                      (room?.strikes ?? 0) >= i 
                        ? 'text-game-danger drop-shadow-[0_0_15px_rgba(239,68,68,0.6)]' 
                        : 'text-game-border opacity-30'
                    }`}
                  >
                    X
                  </span>
                ))}
              </div>
            </div>
          </div>
        </main>

        {/* Footer / Controls (Shared for now, but presenter role can be added) */}
        <footer className="bg-game-panel border border-game-border rounded-xl p-2 md:p-4 flex flex-col md:flex-row gap-2 md:gap-4 items-center shadow-2xl">
          <form onSubmit={handleGuess} className="flex-1 flex flex-col gap-1 w-full">
            <div className="flex gap-2">
              <input 
                type="text" 
                value={guess}
                onChange={(e) => setGuess(e.target.value)}
                placeholder={room?.isStealAttempt ? "¡ROBO!" : "Escribe..."}
                className={`flex-1 bg-game-bg border-2 ${room?.isStealAttempt ? 'border-game-accent animate-pulse' : 'border-game-border'} rounded-lg px-2 md:px-4 py-2 md:py-3 text-sm md:text-base text-white focus:outline-none focus:border-game-success transition-all placeholder:opacity-30`}
                disabled={room?.currentTeam !== ourTeam}
              />
              <button 
                type="submit"
                disabled={room?.currentTeam !== ourTeam || !guess.trim()}
                className="bg-game-success hover:bg-blue-600 disabled:bg-gray-700 text-white font-black px-4 md:px-8 py-2 md:py-3 rounded-lg uppercase text-[10px] md:text-sm tracking-wider transition-all active:scale-95 shadow-lg flex items-center gap-1 md:gap-2"
              >
                {room?.isStealAttempt ? "ROBAR" : "OK"}
              </button>
            </div>
            {(room?.currentTeam !== ourTeam && opponentDraft) && (
              <div className="text-[8px] md:text-[10px] font-black italic text-game-accent animate-pulse px-2 md:px-4">
                EL RIVAL ESCRIBE: <span className="text-white opacity-80 uppercase">{opponentDraft}</span>
              </div>
            )}
          </form>

          <div className="flex gap-2 w-full md:w-auto overflow-x-auto no-scrollbar pb-1 md:pb-0">
            {isHost && (
              <>
                <button 
                  onClick={addStrike}
                  disabled={(room?.strikes ?? 0) >= 3 || room?.isStealAttempt}
                  className="whitespace-nowrap bg-game-danger hover:bg-red-600 border-none text-white font-black px-3 md:px-4 py-1.5 md:py-2 rounded-lg text-[8px] md:text-xs tracking-wider transition-all active:scale-95 shadow-md flex items-center gap-1"
                >
                  <X size={12} className="md:w-3 md:h-3" /> Strike
                </button>
                <button 
                  onClick={nextRound}
                  className="whitespace-nowrap bg-transparent border-2 border-game-accent text-game-accent hover:bg-game-accent/10 font-black px-3 md:px-4 py-1.5 md:py-2 rounded-lg text-[8px] md:text-xs tracking-wider transition-all active:scale-95"
                >
                  Pasar
                </button>
              </>
            )}
            <div className={`flex items-center px-3 md:px-4 py-1.5 md:py-2 bg-black/40 rounded-lg border ${room?.members[room.currentTeam - 1] === user?.uid ? 'border-game-success' : 'border-game-border'}`}>
               <span className="text-[8px] md:text-[10px] font-bold text-gray-400 mr-1 md:mr-2 uppercase">Tu:</span>
               <span className="text-[8px] md:text-xs font-black text-game-accent">{room?.members[0] === user?.uid ? 'EQ 1' : 'EQ 2'}</span>
            </div>
          </div>
        </footer>
      </div>

      {/* Floating Strike Overlay */}
      <AnimatePresence>
        {showStrikeOverlay && (
          <motion.div 
            initial={{ scale: 0.5, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 2, opacity: 0 }}
            className="fixed inset-0 z-[60] flex items-center justify-center pointer-events-none"
          >
            <div className="bg-game-danger p-6 rounded-full shadow-[0_0_80px_rgba(239,68,68,0.8)] border-[8px] border-white">
              <X size={150} color="white" strokeWidth={5} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Game Over Modal */}
      {room?.status === 'finished' && (
        <div className="fixed inset-0 z-[100] bg-black/90 backdrop-blur-md flex items-center justify-center p-4">
          <motion.div 
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-game-panel border-4 border-game-accent p-10 rounded-2xl max-w-lg w-full text-center shadow-glow"
          >
            <Trophy size={60} className="mx-auto text-game-accent mb-4" />
            <h2 className="text-3xl font-black mb-1 uppercase tracking-tighter">¡Juego Terminado!</h2>
            <p className="text-gray-400 mb-6 text-sm">Resultados finales</p>
            
            <div className="flex justify-between mb-8 px-6">
              <div className="text-left">
                <span className="text-[10px] uppercase tracking-widest text-gray-500 font-bold block mb-1">Equipo 1</span>
                <span className="text-4xl font-black text-game-accent">{room.team1Score}</span>
              </div>
              <div className="text-right">
                <span className="text-[10px] uppercase tracking-widest text-gray-500 font-bold block mb-1">Equipo 2</span>
                <span className="text-4xl font-black text-game-accent">{room.team2Score}</span>
              </div>
            </div>

            <button 
              onClick={resetGame}
              className="w-full bg-game-accent hover:brightness-110 text-black font-black py-4 rounded-xl text-lg shadow-lg transition-transform active:scale-95"
            >
              Reiniciar Juego
            </button>
          </motion.div>
        </div>
      )}
    </div>
  );
}

function AnswerCard({ index, text, points, revealed }: { index: number, text: string, points: number, revealed: boolean, key?: any }) {
  return (
    <div className="h-[45px] md:h-[75px] w-full [perspective:1000px]">
      <motion.div 
        initial={false}
        animate={{ rotateX: revealed ? 180 : 0 }}
        transition={{ type: 'spring', damping: 20, stiffness: 100 }}
        className="relative w-full h-full [transform-style:preserve-3d]"
      >
        {/* Front (Hidden) */}
        <div className="absolute inset-0 [backface-visibility:hidden] bg-game-panel border-2 border-game-border rounded-sm flex items-center shadow-lg px-2 md:px-4 overflow-hidden">
          <div className="w-6 h-6 md:w-10 md:h-10 bg-game-accent rounded-full flex items-center justify-center text-xs md:text-xl font-bold text-black mr-2 md:mr-4 shadow-inner">
            {index}
          </div>
          <div className="flex-1 bg-white/5 h-1 md:h-2 rounded-full overflow-hidden">
            <div className="w-full h-full bg-game-accent/10" />
          </div>
        </div>

        {/* Back (Revealed) */}
        <div className="absolute inset-0 [backface-visibility:hidden] [transform:rotateX(180deg)] bg-gradient-to-b from-[#1e40af] to-[#1e3a8a] border-2 border-game-accent rounded-sm shadow-xl flex items-center px-2 md:px-4">
          <span className="text-white text-[10px] md:text-xl font-black uppercase flex-1 truncate">{text}</span>
          <div className="bg-black/40 px-1.5 md:px-3 py-0.5 md:py-1 rounded border border-game-accent/50 text-game-accent font-mono font-bold text-sm md:text-xl ml-1 md:ml-3">
            {points}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
