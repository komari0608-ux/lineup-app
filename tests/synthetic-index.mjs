// All editor tests replace shipped defaults before compiling the inline script.
export function syntheticIndex(input){
  let n=0;
  const html=input.toString('utf8')
    .replace(/nickname:'[^']*', fullName:'', number:''/g,()=>"nickname:'選手"+String.fromCharCode(65+n++)+"', fullName:'', number:''")
    .replace(/(year:'2026', division:'C', name:)'[^']*'/g,"$1'サンプルチーム'")
    .replace(/(date: todayText, place:)'[^']*'(, start:'14:00')/,"$1'市民球場'$2");
  if(n!==10)throw Error('Review the starter roster before running fixtures');
  return html;
}
