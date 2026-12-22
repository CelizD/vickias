"use strict";
const menu=document.querySelector(".menu-toggle");
const nav=document.querySelector("#nav-links");
menu.addEventListener("click",()=>{const open=menu.getAttribute("aria-expanded")==="true";menu.setAttribute("aria-expanded",String(!open));nav.classList.toggle("open",!open);});
nav.querySelectorAll("a").forEach(a=>a.addEventListener("click",()=>{menu.setAttribute("aria-expanded","false");nav.classList.remove("open");}));
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&menu.getAttribute("aria-expanded")==="true"){menu.setAttribute("aria-expanded","false");nav.classList.remove("open");menu.focus();}});
const data={
  onboarding:{kicker:"Directorio de externos",title:"Proveedores",heading:"Empresa / técnico",side:"Proveedores",stats:[["3","Proveedores"],["8","Técnicos"],["2","Invitaciones"]],rows:[["Mecánica Norte","Activo",""],["Servicios Delta","En revisión","warn"],["Montajes Sierra","Invitado","info"]],note:"Invita a un proveedor y administra su acceso al portal."},
  docs:{kicker:"Revisión documental",title:"Cumplimiento",heading:"Requisito",side:"Documentos",stats:[["12","Vigentes"],["3","Por vencer"],["2","En revisión"]],rows:[["Inducción de seguridad","Vigente",""],["Constancia de capacitación","Por vencer","warn"],["Permiso de trabajo","En revisión","info"]],note:"El estado de cumplimiento ayuda a validar la aptitud antes de asignar trabajos."},
  work:{kicker:"Operación en campo",title:"Solicitudes de trabajo",heading:"Solicitud",side:"Trabajos",stats:[["4","Asignadas"],["2","En curso"],["3","Cerradas"]],rows:[["Revisión de compresor","En curso","info"],["Mantenimiento de línea","Por revisar","warn"],["Inspección de equipo","Cerrado",""]],note:"Reúne registros, evidencias y resultados para dar seguimiento al trabajo."}
};
const tabs=Array.from(document.querySelectorAll('[role="tab"]'));
function make(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;}
function show(tab,focus=false){const selection=data[tab.dataset.step];if(!selection)return;tabs.forEach(t=>{const active=t===tab;t.setAttribute("aria-selected",String(active));t.tabIndex=active?0:-1;});document.querySelector("#preview-panel").setAttribute("aria-labelledby",tab.id);document.querySelector("#demo-kicker").textContent=selection.kicker;document.querySelector("#demo-title").textContent=selection.title;document.querySelector("#demo-heading").textContent=selection.heading;document.querySelector("#demo-note").textContent=selection.note;document.querySelectorAll(".side-item").forEach(el=>el.classList.toggle("selected",el.textContent===selection.side));
document.querySelector("#demo-stats").replaceChildren(...selection.stats.map(([value,label])=>{const el=make("div","demo-stat");el.append(make("b","",value),make("span","",label));return el;}));
document.querySelector("#demo-rows").replaceChildren(...selection.rows.map(([name,status,type])=>{const el=make("div","demo-row");el.append(make("span","",name),make("span","tag "+type,status));return el;}));if(focus)tab.focus();}
tabs.forEach((tab,i)=>{tab.addEventListener("click",()=>show(tab));tab.addEventListener("keydown",event=>{let next;switch(event.key){case"ArrowDown":case"ArrowRight":next=(i+1)%tabs.length;break;case"ArrowUp":case"ArrowLeft":next=(i+tabs.length-1)%tabs.length;break;case"Home":next=0;break;case"End":next=tabs.length-1;break;default:return;}event.preventDefault();show(tabs[next],true);});});
show(tabs[0]);
