import type { Worker } from './office';
import type { Sound } from './sound';
import { ui } from './ui';
import { type Pose, blend, ease } from './world';

interface Script {
  department: string;
  pitch: number;
  pace: number;
  turns: { text: string; options: [string, string]; correct: 0 | 1; angry: string }[];
  happy: string;
}

const conversations: Record<Worker['spot']['name'], Script> = {
  Pam: {
    department: 'Correspondence',
    pitch: 334,
    pace: 32,
    turns: [
      {
        text: 'Did you get my email about how many emails we get?',
        options: ['Yes. I printed it for the archive.', 'I unsubscribed.'],
        correct: 0,
        angry: 'Unsubscribed? Fine. Enjoy the daily unsubscribe digest.',
      },
      {
        text: 'Excellent. How should we let the others know?',
        options: ['We could just tell them.', 'Reply all. Twice, for redundancy.'],
        correct: 1,
        angry: 'Out loud? How do I CC my manager on a noise?',
      },
      {
        text: 'And if anyone asks to be taken off the thread?',
        options: ['Take them off.', 'Ask everyone to confirm they saw the request.'],
        correct: 1,
        angry: 'And let them miss the vote on their own removal?',
      },
    ],
    happy: 'I knew I could count on your continued correspondence.',
  },
  Len: {
    department: 'Facilities',
    pitch: 174,
    pace: 26,
    turns: [
      {
        text: 'Someone left one second on the microwave. Is it still in use?',
        options: ['No. Press Clear.', 'Yes. That second belongs to somebody.'],
        correct: 1,
        angry: "Press Clear? That's time theft. I'm calling Payroll.",
      },
      {
        text: 'Exactly. What about my soup?',
        options: ['Book the next available second.', 'Just eat it cold.'],
        correct: 0,
        angry: "It's frozen solid! I packed a spoon, not a chisel.",
      },
      {
        text: 'My booking ends at noon. What if the soup is still cold?',
        options: ['File for an extension before the beep.', 'Take another minute. Nobody will know.'],
        correct: 0,
        angry: 'Bev will know. Her lasagna has the noon slot!',
      },
    ],
    happy: 'A reservation! Finally, some order around here.',
  },
  Kit: {
    department: 'Scheduling',
    pitch: 249,
    pace: 40,
    turns: [
      {
        text: 'We need to cancel the weekly meeting on reducing meetings. Thoughts?',
        options: ['Let us meet to discuss it.', 'Delete the invite and move on.'],
        correct: 0,
        angry: 'Delete it? I already booked a room for the cancellation!',
      },
      {
        text: 'Should I make that a recurring discussion?',
        options: ['Every Tuesday until we agree to stop.', 'Once should do it.'],
        correct: 0,
        angry: 'Once? Then when do we approve the minutes?',
      },
      {
        text: 'The only open slot is during our other meeting.',
        options: ['Cancel both.', 'Put a smaller meeting inside it.'],
        correct: 1,
        angry: 'Both? That leaves a whole hour of unsupervised work!',
      },
    ],
    happy: 'I have never felt more productive. See you on Tuesday.',
  },
  Dale: {
    department: 'Office Supplies',
    pitch: 205,
    pace: 30,
    turns: [
      {
        text: 'Someone put a pen in the pencil cup. Do you see what that means?',
        options: ['The cup has room.', 'The labels are no longer legally binding.'],
        correct: 1,
        angry: 'The fridge has room. Shall I put the pen in there?',
      },
      {
        text: 'Precisely. We need a new label. What should it say?',
        options: ['Writing implements, pending review.', 'Cup.'],
        correct: 0,
        angry: '"Cup"? That authorizes liquids!',
      },
      {
        text: 'I need to sign the requisition. Could I borrow that pen?',
        options: ['Sure, take it.', 'Sorry, that is evidence.'],
        correct: 1,
        angry: "You'd let me sign with Exhibit A? That was a test!",
      },
    ],
    happy: 'Good catch. I will sign in pencil.',
  },
  Bev: {
    department: 'Records',
    pitch: 290,
    pace: 36,
    turns: [
      {
        text: 'I found a folder labeled MISCELLANEOUS. Where does it go?',
        options: ['Under M, with the other mysteries.', 'Straight into recycling.'],
        correct: 0,
        angry: "Recycle it? That's our only copy of the recycling policy!",
      },
      {
        text: 'M is full. It has been full since March.',
        options: ['Throw out March.', 'Open an overflow folder under O.'],
        correct: 1,
        angry: 'We tried that with May. Now nobody can prove it happened.',
      },
      {
        text: 'Lovely. Where do I put the instructions for finding it?',
        options: ['Inside the folder, for safekeeping.', 'On the wall, where people can read them.'],
        correct: 0,
        angry: 'On the wall? Then people could find it without me!',
      },
    ],
    happy: 'A perfect paper trail. Not a single loose end.',
  },
  Gus: {
    department: 'Climate Control',
    pitch: 148,
    pace: 23,
    turns: [
      {
        text: 'It is too hot on my left and too cold on my right. Your recommendation?',
        options: ['Rotate your chair every fifteen minutes.', 'Wear half a sweater.'],
        correct: 0,
        angry: 'I tried that. HR sent the bare half of me home.',
      },
      {
        text: 'But then I will face away from the screen.',
        options: ['Take a break.', 'Rotate the desk at the same time.'],
        correct: 1,
        angry: "A break every turn? I'm already on next Thursday's lunch!",
      },
      {
        text: 'My desk is bolted to the floor.',
        options: ['Rotate the building.', 'Then adjust the thermostat.'],
        correct: 0,
        angry: 'That thermostat is a sticker. I printed it myself.',
      },
    ],
    happy: 'Brilliant. I will ask Facilities to start small. Just this floor.',
  },
};

export class Conversation {
  private readonly panel = ui('speech');
  private readonly line = ui<HTMLButtonElement>('line');
  private readonly choices = ui('choices');
  private readonly closeUp: Pose;
  private text = '';
  private index = 0;
  private turn = 0;
  private wait = 0.35;
  private elapsed = 0;
  private result?: 'happy' | 'angry';
  private readonly script: Script;

  constructor(
    readonly actor: Worker,
    private readonly sound: Sound,
    private readonly from: Pose,
  ) {
    this.closeUp = actor.face(from);
    this.script = conversations[actor.spot.name];
    this.panel.hidden = false;
    ui('speaker').textContent = `${actor.spot.name} · ${this.script.department}`;
    this.line.onclick = () => this.finishLine();
    this.say(this.script.turns[0].text);
  }

  view(t: number) {
    const leaving = this.result === 'happy' && this.line.disabled;
    return blend(this.from, this.closeUp, leaving ? ease(this.wait / 0.35) : ease(t / 0.4));
  }

  private say(text: string) {
    this.text = text;
    this.elapsed = this.index = 0;
    this.line.disabled = false;
    this.line.textContent = '';
    this.choices.replaceChildren();
  }

  private finishLine() {
    if (this.line.disabled) return;
    this.line.disabled = true;
    this.index = this.text.length;
    this.line.textContent = this.text;
    this.sound.quiet();
    this.actor.express(this.actor.mood, false);
    if (this.result) {
      this.wait = this.result === 'angry' ? 1.45 : 1;
      return;
    }
    this.script.turns[this.turn].options.forEach((text, i) => {
      const button = document.createElement('button');
      button.textContent = `${i + 1}. ${text}`;
      button.onclick = () => this.answer(i);
      this.choices.append(button);
    });
  }

  private answer(i: number) {
    if (this.result || !this.line.disabled) return;
    const turn = this.script.turns[this.turn];
    const good = turn.correct === i;
    if (good) this.sound.success();
    else this.sound.negative();
    const mood = good ? 'happy' : 'angry';
    this.actor.express(mood, false);
    this.wait = 0.24;
    if (!good || ++this.turn === this.script.turns.length) {
      this.result = mood;
      this.say(good ? this.script.happy : turn.angry);
    } else this.say(this.script.turns[this.turn].text);
  }

  key(code: string) {
    if (code === 'Space' || code === 'Enter' || code === 'KeyE') this.finishLine();
    if (code === 'Digit1' || code === 'Digit2') this.answer(code === 'Digit1' ? 0 : 1);
  }

  update(dt: number) {
    this.wait -= dt;
    if (this.wait > 0) return;
    if (this.line.disabled) return this.result;
    this.elapsed += dt;
    const { mood } = this.actor;
    const pace = this.script.pace * (mood === 'angry' ? 1.42 : 1);
    const n = Math.min(this.text.length, Math.floor(this.elapsed * pace));
    if (n === this.text.length) {
      this.finishLine();
      return;
    }
    if (n === this.index) return;
    const syllable = Math.floor(n / 3);
    if (Math.floor(this.index / 3) !== syllable || this.index === 0) {
      this.sound.babble(this.script.pitch, mood, syllable);
    }
    this.index = n;
    this.line.textContent = this.text.slice(0, n);
    this.actor.express(mood, n % 3 !== 2);
    return undefined;
  }

  close() {
    this.sound.quiet();
    this.panel.hidden = true;
    this.line.onclick = null;
    this.line.textContent = ui('speaker').textContent = '';
    this.choices.replaceChildren();
  }
}
