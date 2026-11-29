/* Pembaca notifikasi & nominal Rupiah — dipakai halaman depan untuk demo. Disalin dari aplikasi. */
const PALETTE=['#2F7A66','#D08B3C','#4A70A8','#B85C6E','#7A66A8','#5E9E6E','#C4A13A','#C8694A','#4C9BB2','#8C7356','#6C7F8E','#9C5FA6','#3F8F8A','#A8874F'];
const DEFAULTS={
  accounts:[
    {id:'bri',name:'BRI (BRImo)',kind:'bank',initial:0},
    {id:'gopay',name:'GoPay',kind:'wallet',initial:0},
    {id:'shopeepay',name:'ShopeePay',kind:'wallet',initial:0},
    {id:'spaylater',name:'SPayLater',kind:'paylater',initial:0},
    {id:'tunai',name:'Tunai',kind:'cash',initial:0}
  ],
  catsOut:['Makan & Minum','Transportasi','Belanja Online','Belanja Harian','Tagihan & Utilitas','Pulsa & Internet','Kesehatan','Pendidikan','Hiburan','Sedekah & Zakat','Biaya Admin & Bank','Lainnya'],
  catsIn:['Gaji','Usaha','Transfer Masuk','Bonus','Cashback & Refund','Lainnya (Masuk)'],
  budgets:{},
  goals:[],
  recurring:[],
  saveTarget:{min:0,ideal:0}
};
const FEE_CAT='Biaya Admin & Bank';
const ID_MONTHS={jan:1,feb:2,mar:3,apr:4,mei:5,may:5,jun:6,jul:7,agu:8,agt:8,aug:8,sep:9,okt:10,oct:10,nov:11,des:12,dec:12};
const fmtRp=n=>{const v=Math.round(Number(n)||0);return (v<0?'−':'')+'Rp '+Math.abs(v).toLocaleString('id-ID')};
const fmtShort=n=>{const a=Math.abs(n);let s;if(a>=1e9)s=(a/1e9).toLocaleString('id-ID',{maximumFractionDigits:1})+' M';else if(a>=1e6)s=(a/1e6).toLocaleString('id-ID',{maximumFractionDigits:1})+' jt';else if(a>=1e3)s=Math.round(a/1e3).toLocaleString('id-ID')+' rb';else s=String(Math.round(a));return (n<0?'−':'')+s};
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const todayStr=()=>{const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())};
const nowTime=()=>{const d=new Date();return pad(d.getHours())+':'+pad(d.getMinutes())};
const monthOf=d=>d.slice(0,7);
const shiftMonth=(m,k)=>{let [y,mo]=m.split('-').map(Number);mo+=k;while(mo<1){mo+=12;y--}while(mo>12){mo-=12;y++}return y+'-'+pad(mo)};
const daysIn=m=>{const [y,mo]=m.split('-').map(Number);return new Date(y,mo,0).getDate()};
const monthLabel=m=>{const [y,mo]=m.split('-').map(Number);return new Date(y,mo-1,1).toLocaleDateString('id-ID',{month:'long',year:'numeric'})};
const monthShort=m=>{const [y,mo]=m.split('-').map(Number);return new Date(y,mo-1,1).toLocaleDateString('id-ID',{month:'short'})};
const dayLabel=d=>{const [y,mo,da]=d.split('-').map(Number);return new Date(y,mo-1,da).toLocaleDateString('id-ID',{weekday:'long',day:'numeric',month:'long',year:'numeric'})};
const validDate=(y,m,d)=>{if(!(y>=2000&&y<=2100&&m>=1&&m<=12&&d>=1))return false;return d<=new Date(y,m,0).getDate()};
const isDateStr=s=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))return false;const [y,m,d]=s.split('-').map(Number);return validDate(y,m,d)};
const uid=()=>'t'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const $=s=>document.querySelector(s);

/* ---------- parsing nominal ---------- */
function parseAmount(raw,suf){
  let s=String(raw==null?'':raw).trim().replace(/\s/g,'');
  if(!s)return NaN;
  suf=(suf||'').toLowerCase();
  let mult=1;
  if(/^(rb|ribu|k)$/.test(suf))mult=1e3;else if(/^(jt|juta)$/.test(suf))mult=1e6;
  if(mult>1){const n=parseFloat(s.replace(',','.'));return isFinite(n)?Math.round(n*mult):NaN}
  s=s.replace(/[.,]\d{1,2}$/,'');
  s=s.replace(/[.,]/g,'');
  if(!/^\d+$/.test(s))return NaN;
  return parseInt(s,10);
}
function digitsOnly(s){const d=String(s||'').replace(/\D/g,'');return d?parseInt(d,10):0}

/* ---------- tebakan otomatis ---------- */
function guessAccount(t){
  const s=t.toLowerCase();
  if(/spaylater|shopee ?paylater/.test(s))return 'spaylater';
  if(/shopee ?pay|shopeepay/.test(s))return 'shopeepay';
  if(/gopay|gojek|go-?ride|go-?food|go-?car|go-?send|go-?mart|gopaylater/.test(s))return 'gopay';
  if(/brimo|\bbri\b|bank rakyat|qris bri/.test(s))return 'bri';
  if(/shopee/.test(s))return 'shopeepay';
  if(/\btunai\b|\bcash\b|\bcas\b/.test(s))return 'tunai';
  return '';
}
const CAT_RULES=[
  [/gofood|go-food|grabfood|shopeefood|resto|warung|makan|kopi|coffee|cafe|kafe|bakso|nasi|mie|ayam|sate|kfc|mcd|mcdonald|starbucks|janji jiwa|kenangan|minum|jajan|snack|roti/,'Makan & Minum'],
  [/goride|go-ride|gocar|go-car|grab|maxim|bensin|pertalite|pertamax|pertamina|shell|spbu|parkir|\btol\b|e-toll|krl|commuter|mrt|lrt|transjakarta|ojek|taksi|taxi|bluebird|kereta|kai\b|tiket pesawat/,'Transportasi'],
  [/shopee(?!\s?pay)|tokopedia|lazada|blibli|tiktok shop|bukalapak|zalora|checkout|pesanan/,'Belanja Online'],
  [/indomaret|alfamart|alfamidi|superindo|hypermart|transmart|giant|lotte|sayur|pasar|beras|galon|sabun|gas lpg|lpg|gomart|go-mart/,'Belanja Harian'],
  [/\bpln\b|listrik|token|pdam|air bersih|bpjs|tagihan|cicilan|angsuran|kost|kos\b|sewa|asuransi|pajak/,'Tagihan & Utilitas'],
  [/pulsa|paket data|kuota|telkomsel|indosat|\bxl\b|axis|smartfren|\btri\b|by\.u|indihome|wifi|biznet|first media/,'Pulsa & Internet'],
  [/apotek|apotik|klinik|dokter|rumah sakit|\brs\b|obat|halodoc|kimia farma|k24|guardian/,'Kesehatan'],
  [/spp|kursus|sekolah|kuliah|ukt|buku|udemy|ruangguru|pendidikan/,'Pendidikan'],
  [/netflix|spotify|youtube|disney|vidio|bioskop|cgv|xxi|cinema|game|steam|top ?up game|diamond|konser|tiket/,'Hiburan'],
  [/zakat|sedekah|infaq|infak|donasi|kitabisa|wakaf|baznas/,'Sedekah & Zakat'],
  [/biaya admin|biaya transfer|admin fee|biaya layanan/,'Biaya Admin & Bank']
];
const CAT_IN_RULES=[
  [/gaji|salary|payroll|honor|upah/,'Gaji'],
  [/cashback|refund|pengembalian|kembali dana/,'Cashback & Refund'],
  [/bonus|thr|insentif|komisi/,'Bonus'],
  [/penjualan|jualan|omzet|usaha|order masuk/,'Usaha'],
  [/transfer|kiriman|terima|diterima|masuk/,'Transfer Masuk']
];
function guessCategory(t,type){
  const s=t.toLowerCase();
  const rules=type==='in'?CAT_IN_RULES:CAT_RULES;
  for(const [re,c] of rules)if(re.test(s))return c;
  return type==='in'?'Lainnya (Masuk)':'Lainnya';
}
function guessType(t){
  const s=t.toLowerCase();
  if(/top ?up|isi saldo|tarik saldo ke/.test(s))return 'transfer';
  if(/dana masuk|uang masuk|transfer masuk|anda menerima|kamu menerima|telah menerima|diterima dari|terima dari|\bkredit\b|\bcr\b|gaji|cashback|refund|pengembalian dana|kiriman dari/.test(s))return 'in';
  return 'out';
}
function parseDateIn(t){
  let m;
  if((m=t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/))){const y=+m[1],mo=+m[2],d=+m[3];if(validDate(y,mo,d))return y+'-'+pad(mo)+'-'+pad(d)}
  if((m=t.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/))){let d=+m[1],mo=+m[2],y=+m[3];if(y<100)y+=2000;if(validDate(y,mo,d))return y+'-'+pad(mo)+'-'+pad(d)}
  if((m=t.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|mei|may|jun|jul|agu|agt|aug|sep|okt|oct|nov|des|dec)[a-z]*\.?,?\s+(\d{4})\b/i))){const d=+m[1],mo=ID_MONTHS[m[2].toLowerCase()],y=+m[3];if(mo&&validDate(y,mo,d))return y+'-'+pad(mo)+'-'+pad(d)}
  const s=t.toLowerCase();
  if(/\bkemarin\b/.test(s)){const d=new Date();d.setDate(d.getDate()-1);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
  return '';
}
function parseTimeIn(t){
  let m=t.match(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\b/);
  if(!m)m=t.match(/\b([01]?\d|2[0-3])\.([0-5]\d)\s*(?:wib|wita|wit)\b/i);
  return m?pad(+m[1])+':'+m[2]:'';
}
function findAmounts(t){
  // buang tanggal & jam supaya tidak terbaca sebagai nominal
  const clean=t.replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g,' ').replace(/\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/g,' ').replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g,' ');
  const out=[];let m;
  const rp=/(?:rp\.?|idr)\s*(\d[\d.,]*)\s*(rb|ribu|k|jt|juta)?\b/gi;
  while((m=rp.exec(clean))){const before=clean.slice(Math.max(0,m.index-22),m.index).toLowerCase();const v=parseAmount(m[1],m[2]);if(v>0)out.push({v,idx:m.index,isSaldo:/saldo|sisa|limit|tersedia/.test(before),isFee:/biaya|admin|fee/.test(before),rp:true})}
  if(out.length)return out;
  const sf=/(\d+(?:[.,]\d+)?)\s*(rb|ribu|k|jt|juta)\b/gi;
  while((m=sf.exec(clean))){const v=parseAmount(m[1],m[2]);if(v>0)out.push({v,idx:m.index,rp:false,raw:m[0]})}
  if(out.length)return out;
  const pl=/\b\d{1,3}(?:[.,]\d{3})+(?:,\d{2})?\b|\b\d{3,}\b/g;
  while((m=pl.exec(clean))){const v=parseAmount(m[0]);if(v>=100&&!(v>=1900&&v<=2100&&m[0].length===4))out.push({v,idx:m.index,rp:false,raw:m[0]})}
  return out;
}
function extractMerchant(t){
  const m=t.match(/(?:\bke\b|\bkepada\b|\bdi\b|\bmerchant\b|\bpenerima\b|\btujuan\b|\bdari\b)\s*:?\s+([A-Za-z0-9&'.\-\/ ]{2,48})/i);
  if(!m)return '';
  let s=m[1].split(/\s+(?:sebesar|senilai|pada|tanggal|tgl|berhasil|telah|dengan|menggunakan|via|pukul|jam|dibayar)\b|\s*(?:rp|idr)\.?\s*\d/i)[0];
  s=s.replace(/[.\-\s]+$/,'').trim();
  return s.length>=2?s:'';
}
function cleanNote(t){
  let s=t.replace(/(?:rp\.?|idr)\s*\d[\d.,]*/ig,' ').replace(/\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/g,' ').replace(/\b\d{1,2}[:.]\d{2}(?::\d{2})?\s*(wib|wita|wit)?\b/ig,' ')
    .replace(/\b(berhasil|sukses|telah|sebesar|senilai|pada|tanggal|tgl|pukul|jam|biaya admin|admin|saldo|anda|kamu)\b/ig,' ').replace(/[.,:;!]+(\s|$)/g,' ').replace(/\s+/g,' ').trim();
  if(s.length>60)s=s.slice(0,60).replace(/\s+\S*$/,'');
  return s;
}
/** Baca satu potongan teks (notifikasi atau ketik cepat) jadi draf transaksi. */
function parseText(text,opts){
  opts=opts||{};
  const t=String(text||'').trim();
  if(!t)return null;
  const amts=findAmounts(t);
  const main=amts.find(a=>!a.isSaldo&&!a.isFee)||amts.find(a=>!a.isSaldo);
  if(!main)return null;
  const feeA=amts.find(a=>a.isFee&&a!==main);
  let type=guessType(t);
  const acc=guessAccount(t);
  const d={type,amount:main.v,fee:feeA?feeA.v:0,date:parseDateIn(t)||opts.date||todayStr(),time:parseTimeIn(t)||'',account:acc||opts.account||'bri',toAccount:'',category:'',note:''};
  if(type==='transfer'){
    const s=t.toLowerCase();
    const wallet=/shopee ?pay/.test(s)?'shopeepay':(/gopay|gojek/.test(s)?'gopay':'');
    const fromBri=/bri|brimo/.test(s);
    d.toAccount=wallet||'gopay';
    d.account=fromBri||!wallet?'bri':'bri';
    if(d.toAccount===d.account)d.toAccount='gopay';
    d.category='';
  }else{
    d.category=guessCategory(t.replace(/(biaya|admin|fee)[^\n.]{0,30}/ig,' '),type);
  }
  if(opts.quick){
    let note=t;
    if(main.raw)note=note.replace(main.raw,' ');
    note=note.replace(/(?:rp\.?|idr)\s*\d[\d.,]*\s*(rb|ribu|k|jt|juta)?/ig,' ')
      .replace(/\b(pakai|pake|via|dari|dengan|lewat)\s+(gopay|shopee ?pay|spaylater|bri|brimo|tunai|cash)\b/ig,' ')
      .replace(/\b(gopay|shopee ?pay|spaylater|brimo|bri|tunai|cash)\b/ig,' ')
      .replace(/\bkemarin\b/ig,' ').replace(/\s+/g,' ').trim();
    d.note=note.charAt(0).toUpperCase()+note.slice(1);
  }else{
    d.note=extractMerchant(t)||cleanNote(t);
  }
  if(type==='transfer'&&(!d.note||d.note.length<4))d.note='Top up '+({gopay:'GoPay',shopeepay:'ShopeePay',spaylater:'SPayLater'}[d.toAccount]||'saldo');
  if(type==='transfer'&&!opts.quick)d.note='Top up '+({gopay:'GoPay',shopeepay:'ShopeePay',spaylater:'SPayLater'}[d.toAccount]||'saldo');
  return d;
}
function parseNotifBlock(text){
  const parts=String(text||'').split(/\n\s*\n+/).map(s=>s.trim()).filter(Boolean);
  const res=[];
  for(const p of parts){const d=parseText(p);if(d)res.push(d)}
  return res;
}

