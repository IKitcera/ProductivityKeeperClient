import {DiaryViewConfig} from "./diary.component";

// `backgroundImage` only feeds the mood swatch itself now — the page stays on
// the app's own dark surface, and `accentColor` is the one color from that
// gradient that gets to show up there (header glow, avatar ring, active state).
export const gradients: DiaryViewConfig[] = [
  {
    name: 'Default',
    backgroundImage: 'linear-gradient(135deg, var(--mat-dialog-container-group-background), var(--mat-card-color))',
    accentColor: 'var(--primary)'
  },
  {
    name: 'Cotton Candy Skies',
    backgroundImage: 'linear-gradient(to right top, #d16ba5, #c777b9, #ba83ca, #aa8fd8, #9a9ae1, #8aa7ec, #79b3f4, #69bff8, #52cffe, #41dfff, #46eefa, #5ffbf1)',
    accentColor: '#8aa7ec'
  },
  {
    name: 'Twilight Lagoon',
    backgroundImage: 'linear-gradient(to right top, #6d327c, #485DA6, #00a1ba, #00BF98, #36C486)',
    accentColor: '#2e9fc0'
  },
  {
    name: 'Sunset Mirage',
    backgroundImage: 'linear-gradient(to right top, #ff7c7c, #da6d94, #00a1ba, #00BF98, #a6679d)',
    accentColor: '#e07690'
  },
  {
    name: 'Berry Velvet',
    backgroundImage: 'linear-gradient(to right top, #ff7c7c, #da6d94, #a6679d)',
    accentColor: '#da6d94'
  },
  {
    name: 'Royal Dusk',
    backgroundImage: 'linear-gradient(to right top, #a6679d, #455779, #2f4858)',
    accentColor: '#8a6ba0'
  },
  {
    name: 'Minted Lake',
    backgroundImage: 'linear-gradient(to right top, #c4ffe1, #75b3b2, #426a78)',
    accentColor: '#5fa8a6'
  },
  {
    name: 'Glacier Depths',
    backgroundImage: 'linear-gradient(to right top, #c4ffe1, #99d9cb, #75b3b2, #598e97, #426a78, #2f4858)',
    accentColor: '#5c9199'
  },
  {
    name: 'Lemonade Dream',
    backgroundImage: 'linear-gradient(to right top, #fac4ff, #ffbee8, #ffbec4, #ffca9b, #ffe07a, #f9f871)',
    accentColor: '#ffca6e'
  },
  {
    name: 'Emerald Abyss',
    backgroundImage: 'linear-gradient(to right top, #205a13, #005a33,#00574a, #094e5d, #094e5d, #2f4858)',
    accentColor: '#0c7a5c'
  },
  {
    name: 'Desert Aurora',
    backgroundImage: 'linear-gradient(90deg, rgba(255, 125, 125, 1) 0%, rgba(199, 150, 87, 1) 36%, rgba(19, 53, 92, 1) 100%)',
    accentColor: '#c79657'
  }
];
