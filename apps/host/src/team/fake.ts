import type { Command } from '../gateway/sandbox.ts'

// Fixed offline adapter. The only input is the manifest envelope on stdin.
// Keep the process alive briefly so parallelism is observable on local machines.
export function fakeCommand(): Command {
  const program = `
    const request=JSON.parse(require('node:fs').readFileSync(0,'utf8'))
    const emit=e=>console.log(JSON.stringify(e))
    emit({type:'turn.started'})
    const {manifest:m,inputs,file}=request
    const refs=m.handoffs.map(h=>h.digest.slice(0,12))
    const text=inputs.map(x=>x.summary).join(' ').slice(0,600)
    let summary=m.objective.slice(0,500)
    const sum=/^([0-9]{1,6}) *[+] *([0-9]{1,6}) *[?？]?$/.exec(summary)
    if(m.outputSpec==='回答' && sum) summary=String(Number(sum[1])+Number(sum[2]))
    if (m.outputSpec==='资料要点') summary=summary.split(/[。\\n]/).filter(Boolean).join('、')
    if (m.outputSpec==='摘要') summary='摘要 · '+text
    else if(refs.length) summary+=' · '+refs.join(',')+' · '+text
    const replacement=m.writeSet.length ? file.trimEnd()+'\\n'+m.taskId+' '+m.revision+' '+refs.join(',')+'\\n' : ''
    setTimeout(()=>{
      emit({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({summary,replacement})}})
      emit({type:'turn.completed'})
    },m.repo ? 350 : 35)
  `
  return { bin: process.execPath, args: ['--permission', '-e', program], env: { LANG: 'C' } }
}
