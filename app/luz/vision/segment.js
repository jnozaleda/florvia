// DeepLab ADE20K. The camera frame never leaves this worker.
importScripts('tf.min.js')
async function load(){
 try{
 importScripts('tf-backend-wasm.min.js')
 tf.wasm.setWasmPaths(new URL('./',self.location.href).href)
 tf.wasm.setThreadsCount(1)
 if(!await tf.setBackend('wasm'))throw Error()
 }catch{await tf.setBackend('cpu')}
 const net=await tf.loadGraphModel(new URL('model.json',self.location.href).href)
 onmessage=async({data:{images,w,h}})=>{
 try{
 const width=images.length===1?w:w+280
 const pixels=new Uint8Array(width*h*4)
 images.forEach((buffer,i)=>{
 const bytes=new Uint8Array(buffer)
 for(let row=0;row<h;row++)pixels.set(bytes.subarray(row*w*4,(row+1)*w*4),(row*width+i*280)*4)
 })
 const out=tf.tidy(()=>net.execute(tf.browser.fromPixels({data:pixels,width,height:h}).expandDims(),'logits/semantic/BiasAdd').slice([0,0,0,0],[1,Math.ceil(h/4),Math.ceil(width/4),-1]).argMax(3))
 try{
 const labels=await out.data(),shape=out.shape
 const results=images.map((_,i)=>{
 const sw=Math.ceil(w/4),sh=shape.at(-2),mask=new Int32Array(sw*sh)
 for(let j=0;j<sh;j++){
 const start=j*shape.at(-1)+i*70
 mask.set(labels.subarray(start,start+sw),j*sw)
 }
 // Average colour of each cell of the mask: it tells a white wall from the sky (dome.js).
 const tone=new Uint8Array(sw*sh*3)
 for(let y=0;y<sh;y++)for(let x=0;x<sw;x++)for(let c=0;c<3;c++){
 let sum=0,n=0
 for(let v=y*4;v<Math.min(h,y*4+4);v++)for(let u=x*4;u<Math.min(w,x*4+4);u++){sum+=pixels[(v*width+u+i*280)*4+c];n++}
 tone[(y*sw+x)*3+c]=n?sum/n:0
 }
 return {...inspect(mask,sw,sh),mask:Uint8Array.from(mask),tone,w:sw,h:sh}
 })
 postMessage({results})
 }finally{out.dispose()}
 }catch(e){postMessage({error:e.message})}
 }
 postMessage({ready:tf.getBackend()})
}
// A small tree in a pot is often labelled as a plant: with no tree in sight, a tall plant is taken as one.
function inspect(labels,w,h){
 const info=measure(labels,w,h,false)
 if(info.tree||info.area>.02)return info
 const potted=measure(labels,w,h,true)
 return potted.tree&&potted.tree.bottom-potted.tree.top>.3?potted:info
}
function measure(labels,w,h,potted){
 const sums=new Uint32Array(151),columns=new Uint32Array(w),rows=new Uint32Array(h)
 let sum=0
 for(let i=0;i<w*h;i++){
 const v=labels[i]===73||potted&&labels[i]===18?5:labels[i];sums[v]++
 if(v===5){columns[i%w]++;rows[Math.floor(i/w)]++;sum+=i%w}
 }
 const area=sums[5]/(w*h)
 const info={area,sky:sums[3]/(w*h),wall:sums[1]/(w*h),building:(sums[2]+sums[26])/(w*h),awning:(sums[87]+sums[102])/(w*h),plant:sums[18]/(w*h)}
 if(area<.038)return info
 function q(hist,f){
 let c=0
 for(let i=0;i<hist.length;i++){c+=hist[i];if(c>=f*sums[5])return (i+.5)/hist.length}
 }
 const left=q(columns,.025),right=q(columns,.975),top=q(rows,.015),bottom=q(rows,.985)
 if(bottom-top<.17||right-left<.095)return info
 return {...info,tree:{left,right,top,bottom,center:sum/(w*sums[5])}}
}
load().catch(e=>postMessage({error:e.message}))
