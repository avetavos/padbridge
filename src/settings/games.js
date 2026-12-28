'use strict';
/* Text and original artwork for each game profile. */
const CAMPAIGN_ONLY = 'ใช้กับโหมดเนื้อเรื่องเท่านั้น ในโหมดออนไลน์ การแปลงเมาส์เป็นจอยเสี่ยงโดนแบนทั้งบัญชีและเครื่อง';
const COMMON_TIPS = ['ปิด aim assist เพราะมันจะหน่วงและดึงเมาส์', 'ตั้งความไวก้านขวาสูงสุด เพื่อให้หันได้เร็ว'];

window.GAMES = {
  general: {
    tips: [...COMMON_TIPS, 'ถ้ามีให้เลือก ตั้ง response curve เป็น Linear และ deadzone ต่ำสุด'],
    art: '<rect width="320" height="180" fill="#1d3b2c"/><g fill="#2f6b4c"><rect x="136" y="26" width="48" height="128" rx="10"/><rect x="96" y="66" width="128" height="48" rx="10"/></g><circle cx="160" cy="90" r="14" fill="#8fe0b4"/>',
  },
  gta5: {
    about: 'ปุ่มตามค่าเริ่มต้นของ GTA V บน PC กด F ขึ้นลงรถแล้วชุดปุ่มสลับให้เอง ถ้าสลับผิดกด Z ส่วนเครื่องบินกด B',
    tips: ['ตั้ง Targeting Mode เป็น Free Aim เพื่อปิดการล็อกเป้า', 'ตั้งความไวมองและเล็งให้สูงสุด ทั้งมุมมองบุคคลที่หนึ่งและสาม', 'กด V เพื่อเปลี่ยนเป็นมุมมองบุคคลที่หนึ่ง', 'Esc เปิดเมนูของเกม ถ้าจะปล่อยเมาส์ให้กด F8 หรือ \\'],
    art: '<rect width="320" height="180" fill="#40264f"/><circle cx="160" cy="96" r="46" fill="#f2915c"/><rect y="104" width="320" height="76" fill="#1f1730"/><path d="M150 104h20l90 76H60z" fill="#332a47"/><path d="M158 112h4l3 14h-10zM154 134h12l6 24h-24z" fill="#f2d08c"/>',
  },
  gta6: {
    about: 'ใช้ปุ่มแบบ GTA V บน PC แอปดูจากภาพเกมว่าอยู่ในยานพาหนะหรือไม่ แล้วสลับชุดปุ่มให้เอง ถ้าสลับผิดกด Z',
    tips: [
      'Control Scheme: Default',
      'Controller: Look และ Aim Sensitivity 14, Look และ Aim Acceleration 14, Aim Response Curve เป็น Standard, Deadzone (Right Stick) 0, View Button เป็น Camera',
      'Gameplay: Targeting เป็น Free Aim, Aim Assist Strength 0, ปิด Shooting Assist, Aiming เป็น Hold',
      'Camera: Horizontal และ Vertical Follow Speed ตอนเดินเท้าเป็น 0, ปิด Weapon Sway และ Camera Shake',
      'UI: Minimap เป็น Dynamic เพราะแอปใช้แผนที่ย่อดูว่าขึ้นหรือลงยานพาหนะ',
      'Esc เปิดเมนูของเกม ถ้าจะปล่อยเมาส์ให้กด F8 หรือ \\',
    ],
    art: '<rect width="320" height="180" fill="#f08a7b"/><rect width="320" height="70" fill="#d4608f"/><circle cx="214" cy="92" r="40" fill="#ffd9a0"/><rect y="112" width="320" height="68" fill="#2b6f86"/><g fill="#1d2b44"><path d="M84 180c4-50 2-80-6-112l8-2c10 34 14 66 10 114z"/><path d="M82 66c-18-14-38-12-50 4 18-6 34-6 50-4zM82 66c-4-20-20-30-38-26 16 6 28 14 38 26zM82 66c6-20 24-28 42-20-18 2-32 10-42 20zM82 66c20-10 40-4 48 14-16-10-32-14-48-14z"/></g>',
  },
  cod: {
    notice: CAMPAIGN_ONLY,
    tips: ['ตั้ง Aim Response Curve Type เป็น Linear', 'ลด Right Stick Min (deadzone) ให้ต่ำสุดเท่าที่ภาพไม่ไหล', ...COMMON_TIPS],
    art: '<rect width="320" height="180" fill="#27302a"/><g fill="none" stroke="#9fb58d" stroke-width="3"><circle cx="160" cy="90" r="52"/><circle cx="160" cy="90" r="24"/><path d="M160 20v44M160 116v44M90 90h44M186 90h44"/></g><circle cx="160" cy="90" r="4" fill="#ff8a5c"/>',
  },
  deadspace: {
    about: 'เกมนี้เป็นมุมมองบุคคลที่สาม แต่เล็งด้วยเมาส์ได้แบบเดียวกัน',
    tips: [...COMMON_TIPS, 'ใช้ชุดปุ่ม Default ของเกม เพราะปุ่มตั้งไว้ตามชุดนี้'],
    art: '<rect width="320" height="180" fill="#0f1c26"/><circle cx="222" cy="70" r="58" fill="#21465a"/><circle cx="242" cy="60" r="58" fill="#0f1c26" opacity=".55"/><g fill="#5fd0e6"><rect x="60" y="48" width="14" height="16" rx="3"/><rect x="60" y="70" width="14" height="16" rx="3"/><rect x="60" y="92" width="14" height="16" rx="3"/><rect x="60" y="114" width="14" height="16" rx="3" opacity=".3"/></g>',
  },
  battlefield: {
    notice: CAMPAIGN_ONLY,
    about: 'ขับรถขนส่งให้กด Z เพื่อสลับชุดปุ่ม ส่วนรถถังใช้ชุดเดินเท้าได้เลย',
    tips: COMMON_TIPS,
    art: '<rect width="320" height="180" fill="#5b6f7a"/><path d="M0 120l70-54 50 38 66-62 134 88v50H0z" fill="#3a4a54"/><path d="M0 146l90-30 80 22 70-26 80 24v44H0z" fill="#232e35"/><path d="M236 34l26 8-26 8-6-8z" fill="#e8eef1"/>',
  },
};
