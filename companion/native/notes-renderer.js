'use strict';
window.sharedNotes.onContent(value=>{
  // No markup evaluation, navigation, or OS input injection.
  document.getElementById('content').textContent=typeof value?.text==='string'?value.text:'';
});
