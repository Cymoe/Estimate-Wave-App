import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';

// WebKit exposes speech recognition on some iPads. Dictation on the
// system keyboard remains available without granting the site mic access.
type Recognition = {
  lang: string;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
  start(): void;
  abort(): void;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function Dictate({ onText, onHelp, disabled }: {
  onText: (text: string) => void;
  onHelp: () => void;
  disabled: boolean;
}) {
  const current = useRef<Recognition>();
  const [active, setActive] = useState(false);
  useEffect(() => () => {
    const speech = current.current;
    current.current = undefined;
    speech?.abort();
  }, []);
  function toggle() {
    if (current.current) {
      const speech = current.current;
      current.current = undefined;
      setActive(false);
      speech.abort();
      return;
    }
    const browser = window as SpeechWindow;
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Recognition) return onHelp();
    try {
      const speech = new Recognition();
      current.current = speech;
      speech.lang = navigator.language;
      speech.onresult = e => {
        if (current.current === speech) onText(e.results[0][0].transcript);
      };
      speech.onerror = () => {
        if (current.current === speech) onHelp();
      };
      speech.onend = () => {
        if (current.current === speech) {
          current.current = undefined;
          setActive(false);
        }
      };
      setActive(true);
      speech.start();
    } catch {
      current.current = undefined;
      setActive(false);
      onHelp();
    }
  }
  return <button type="button" className="sc-mic" aria-pressed={active} disabled={disabled}
    aria-label={active ? 'Cancel dictation' : 'Dictate search'} onClick={toggle}>
    {active ? <><Square size={14} /> Listening</> : <Mic size={19} />}
  </button>;
}
