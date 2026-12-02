import { useMemo } from 'react';
import { motion } from 'framer-motion';
import { createAvatar } from '@dicebear/core';
import { adventurer, avataaars, notionists, pixelArt } from '@dicebear/collection';
import type { AvatarConfig, AvatarStyle } from '../lib/api';

const AURA_BG: Record<string, { hex: string; border: string }> = {
  'warm-sand': { hex: 'ffedd5', border: '#fed7aa' },
  'golden-sunrise': { hex: 'fef3c7', border: '#fcd34d' },
  'cyber-indigo': { hex: 'e0e7ff', border: '#a5b4fc' },
  'jade-mist': { hex: 'd1fae5', border: '#6ee7b7' },
};

const ACCESSORY_BADGE: Record<string, { icon: string; label: string }> = {
  smartband: { icon: '⌚', label: '智能手环' },
  'gold-watch': { icon: '🪙', label: '行情金表' },
  'coffee-cup': { icon: '☕', label: '冰美式' },
  'gourd-charm': { icon: '✨', label: '琉璃葫芦' },
  tablet: { icon: '🎨', label: '设计画板' },
};

const PET_BADGE: Record<string, { icon: string; label: string }> = {
  'gourd-spirit': { icon: '🧡', label: '小葫芦精灵' },
  cat: { icon: '🐱', label: '桌面橘猫' },
  bot: { icon: '🤖', label: '巡航助手' },
};

const BOTTOM_BADGE: Record<string, string> = {
  jeans: '牛仔裤',
  cargo: '工装裤',
  slacks: '垂感西裤',
  joggers: '居家裤',
};

function buildDiceBearDataUri(avatar: AvatarConfig): string {
  const style: AvatarStyle = avatar.style ?? 'avataaars';
  const seed = avatar.seed || 'xiaohulu-master';
  const bg = (AURA_BG[avatar.aura] ?? AURA_BG['warm-sand']!).hex;

  if (style === 'pixel-art') {
    const hatMap: Record<string, string | undefined> = {
      none: undefined,
      beanie: 'variant01',
      cap: 'variant03',
      beret: 'variant06',
      headphones: 'variant08',
      crown: 'variant10',
    };
    const glassMap: Record<string, string | undefined> = {
      none: undefined,
      'round-tech': 'light02',
      'sleek-shades': 'dark04',
      monocle: 'dark01',
    };
    const clothMap: Record<string, string> = {
      tee: 'variant01',
      hoodie: 'variant06',
      jacket: 'variant12',
      blazer: 'variant19',
    };
    const mouthMap: Record<AvatarConfig['mood'], string> = {
      happy: 'happy09',
      focused: 'happy01',
      curious: 'happy05',
      chill: 'happy03',
    };
    const hat = hatMap[avatar.hat];
    const glasses = glassMap[avatar.glasses];
    return createAvatar(pixelArt, {
      seed,
      backgroundColor: [bg],
      radius: 16,
      hatProbability: hat ? 100 : 0,
      ...(hat ? { hat: [hat as never] } : {}),
      glassesProbability: glasses ? 100 : 0,
      ...(glasses ? { glasses: [glasses as never] } : {}),
      clothing: [clothMap[avatar.top] as never],
      mouth: [mouthMap[avatar.mood] as never],
      accessoriesProbability: avatar.accessory !== 'none' ? 100 : 0,
    }).toDataUri();
  }

  if (style === 'notionists') {
    const glassMap: Record<string, string | undefined> = {
      none: undefined,
      'round-tech': 'variant01',
      'sleek-shades': 'variant03',
      monocle: 'variant04',
    };
    const browsMap: Record<AvatarConfig['mood'], string> = {
      happy: 'variant01',
      focused: 'variant05',
      curious: 'variant08',
      chill: 'variant12',
    };
    const lipsMap: Record<AvatarConfig['mood'], string> = {
      happy: 'variant07',
      focused: 'variant15',
      curious: 'variant22',
      chill: 'variant01',
    };
    const glasses = glassMap[avatar.glasses];
    return createAvatar(notionists, {
      seed: `${seed}-${avatar.hat}-${avatar.top}`,
      backgroundColor: [bg],
      radius: 16,
      glassesProbability: glasses ? 100 : 0,
      ...(glasses ? { glasses: [glasses as never] } : {}),
      brows: [browsMap[avatar.mood] as never],
      lips: [lipsMap[avatar.mood] as never],
    }).toDataUri();
  }

  if (style === 'adventurer') {
    const glassMap: Record<string, string | undefined> = {
      none: undefined,
      'round-tech': 'variant01',
      'sleek-shades': 'variant04',
      monocle: 'variant02',
    };
    const mouthMap: Record<AvatarConfig['mood'], string> = {
      happy: 'variant01',
      focused: 'variant12',
      curious: 'variant19',
      chill: 'variant06',
    };
    const glasses = glassMap[avatar.glasses];
    return createAvatar(adventurer, {
      seed: `${seed}-${avatar.hat}-${avatar.top}`,
      backgroundColor: [bg],
      radius: 16,
      glassesProbability: glasses ? 100 : 0,
      ...(glasses ? { glasses: [glasses as never] } : {}),
      earringsProbability: avatar.accessory !== 'none' ? 100 : 0,
      mouth: [mouthMap[avatar.mood] as never],
    }).toDataUri();
  }

  // Default: Avataaars (richest LEGO-like modular wardrobe!)
  const topMap: Record<string, string> = {
    none: 'shortFlat',
    beanie: 'winterHat02',
    cap: 'shortCurly',
    beret: 'hat',
    headphones: 'dreads01',
    crown: 'frizzle',
  };
  const hatColorMap: Record<string, string> = {
    beanie: 'd95d39',
    beret: '9a3412',
    crown: 'f59e0b',
    cap: '1f1b18',
  };
  const accMap: Record<string, string | undefined> = {
    none: undefined,
    'round-tech': 'round',
    'sleek-shades': 'wayfarers',
    monocle: 'prescription02',
  };
  const clothMap: Record<string, string> = {
    tee: 'graphicShirt',
    hoodie: 'hoodie',
    jacket: 'collarAndSweater',
    blazer: 'blazerAndShirt',
  };
  const clothColorMap: Record<string, string> = {
    tee: 'ffffff',
    hoodie: 'ff5c5c',
    jacket: '262e33',
    blazer: '3c4f5c',
  };
  const moodMap: Record<AvatarConfig['mood'], { eyes: string; mouth: string }> = {
    happy: { eyes: 'happy', mouth: 'smile' },
    focused: { eyes: 'default', mouth: 'serious' },
    curious: { eyes: 'surprised', mouth: 'twinkle' },
    chill: { eyes: 'wink', mouth: 'default' },
  };

  const acc = accMap[avatar.glasses];
  const mood = moodMap[avatar.mood] ?? moodMap.happy;

  return createAvatar(avataaars, {
    seed,
    backgroundColor: [bg],
    radius: 16,
    top: [(topMap[avatar.hat] ?? 'shortFlat') as never],
    hatColor: [(hatColorMap[avatar.hat] ?? 'd95d39') as never],
    accessoriesProbability: acc ? 100 : 0,
    ...(acc ? { accessories: [acc as never] } : {}),
    clothing: [(clothMap[avatar.top] ?? 'hoodie') as never],
    clothesColor: [(clothColorMap[avatar.top] ?? '3c4f5c') as never],
    eyes: [mood.eyes as never],
    mouth: [mood.mouth as never],
    facialHairProbability: 0,
  }).toDataUri();
}

interface PersonaAvatarProps {
  avatar: AvatarConfig;
  size?: number;
}

/**
 * Offline artist-drawn modular Avatar powered by @dicebear/core + @dicebear/collection.
 * Combines 4 switchable illustration styles (Avataaars / Pixel Art / Notionists / Adventurer)
 * with floating RPG equipment badges for wristbands, charms, bottoms, and desktop pets.
 */
export function PersonaAvatar({ avatar, size = 196 }: PersonaAvatarProps) {
  const dataUri = useMemo(() => buildDiceBearDataUri(avatar), [avatar]);
  const aura = AURA_BG[avatar.aura] ?? AURA_BG['warm-sand']!;
  const accBadge = ACCESSORY_BADGE[avatar.accessory];
  const petBadge = PET_BADGE[avatar.pet];
  const bottomLabel = BOTTOM_BADGE[avatar.bottom];

  return (
    <div className="relative flex flex-col items-center gap-2 select-none">
      <motion.div
        animate={{ y: [0, -3, 0] }}
        transition={{ duration: 3.4, repeat: Infinity, ease: 'easeInOut' }}
        style={{ width: size, height: size, borderColor: aura.border }}
        className="relative rounded-[24px] border-2 bg-white shadow-[0_8px_24px_rgba(20,20,22,0.07)] overflow-visible"
      >
        <img
          src={dataUri}
          alt="主人数字分身"
          width={size}
          height={size}
          className="w-full h-full rounded-[22px] object-cover"
          draggable={false}
        />

        {/* Floating Desktop Pet Pill */}
        {petBadge && (
          <motion.div
            animate={{ y: [0, -4, 0] }}
            transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut', delay: 0.4 }}
            className="absolute -left-3 -bottom-2 px-2 py-0.5 rounded-full bg-white border border-[#fed7aa] shadow-sm text-[10.5px] font-semibold text-[#9a3412] flex items-center gap-1"
            title="已召唤的桌面小跟班"
          >
            <span>{petBadge.icon}</span>
            <span>{petBadge.label}</span>
          </motion.div>
        )}

        {/* Floating Wrist/Hand Accessory Pill */}
        {accBadge && (
          <div
            className="absolute -right-3 -top-2 px-2 py-0.5 rounded-full bg-[#1f1b18] text-white shadow-sm text-[10.5px] font-semibold flex items-center gap-1"
            title="当前佩戴配饰"
          >
            <span>{accBadge.icon}</span>
            <span>{accBadge.label}</span>
          </div>
        )}
      </motion.div>

      {/* Subtle Bottom Outfit Pill */}
      {bottomLabel && (
        <div className="text-[10.5px] text-[#6b7280] flex items-center gap-1.5 pt-1">
          <span className="px-2 py-0.5 rounded-full bg-[#f3f4f6] text-[#374151] font-medium">
            下装：{bottomLabel}
          </span>
        </div>
      )}
    </div>
  );
}
