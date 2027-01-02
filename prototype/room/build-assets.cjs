// Build only the original artwork used by the authoritative renderer.
// Source assets remain in public/; no duplicate generated binaries in Git.
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../../public');
const assets=[
  'assets/Forest-32.png','assets/farm.png','assets/city_full.png','assets/town.png',
  'assets/flags.png','assets/fire.png','assets/Combat2.png','assets/player_indicators.png',
  'assets/colour_bar-blue.png','assets/colour_bar-white.png','assets/supply_route.png',
  'assets_test/road_textured02.png','assets_test/movement_path.png','assets_test/movement_arrows_32.png',
  'assets_test/box_surround_32.png','assets_test/box_surround_teal.png','assets/retreat_constraints_32.png',
  ...fs.readdirSync(path.join(root,'assets/unit_sprites')).filter(n=>n.endsWith('.png')).sort().map(n=>'assets/unit_sprites/'+n)
];
const data=Object.fromEntries(assets.map(name=>[name,fs.readFileSync(path.join(root,name)).toString('base64')]));
const page=fs.readFileSync(path.join(__dirname,'rendered-page.html'),'utf8');
// Emit static public movement definitions, never enemy-specific state.
const UnitData=require(path.join(root,'src/components/unit_data.js'));
const Factions=require(path.join(root,'data/factions.js'));
const types=[...new Set(Object.values(Factions).flatMap(f=>(f.units||[]).map(u=>u.type)))].sort();
const publicMovement=Object.fromEntries(types.map(type=>[type,new UnitData(type).stats.movement]));
// Unit artwork is public static data, independent of any room, turn or role.
 // Embed it in the already-authenticated client module to avoid a per-unit
 // network/image-auth round trip on board and roster redraws.
const unitSprites=Object.fromEntries(Object.entries(data).filter(([name])=>name.startsWith('assets/unit_sprites/')));
const client='const UNIT_SPRITES='+JSON.stringify(unitSprites)+';\nconst PUBLIC_MOVEMENT='+JSON.stringify(publicMovement)+';\n'+fs.readFileSync(path.join(root,'lib/astar.js'),'utf8')+'\nvar Graph=window.Graph,astar=window.astar;\n'+fs.readFileSync(path.join(root,'src/route_planner.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'wire-frame.mjs'),'utf8').replace(/^export /gm,'')+'\n'+fs.readFileSync(path.join(__dirname,'rendered-client.js'),'utf8');
fs.writeFileSync(path.join(__dirname,'visual-assets.mjs'),
  '// Generated from original artwork and the projection renderer. Do not edit.\n'+
  'export const renderedPage='+JSON.stringify(page)+';\n'+
  'export const renderedClient='+JSON.stringify(client)+';\n'+
  'export const visualAssets='+JSON.stringify(data)+';\n');
