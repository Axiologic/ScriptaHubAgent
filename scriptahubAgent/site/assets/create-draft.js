// Keep both creation modes in memory only while the UI switches languages.
// Preset labels change, so restore by option position. Free text stays verbatim.
export function creationDraft(root) {
  const sections = [...root.querySelectorAll('[data-create-mode]')];
  return {
    active: sections.find(section => !section.hidden)?.dataset.createMode,
    restore(section) {
      const previous = sections.find(item => item.dataset.createMode === section.dataset.createMode);
      if (!previous) return;
      const form = section.querySelector('form');
      for (const field of previous.querySelectorAll('input[name], textarea[name], select[name]')) {
        if (field.type === 'checkbox' || field.type === 'hidden') continue;
        const target = form.elements.namedItem(field.name);
        if (!target) continue;
        if (field.type === 'file') {
          if (!field.files.length) continue;
          target.files = field.files;
          target.dispatchEvent(new Event('change', {bubbles:true}));
        } else target.value = field.value;
      }
      for (const picker of form.querySelectorAll('[data-instruction-picker]')) {
        const old = previous.querySelector('[data-instruction-picker="' + picker.dataset.instructionPicker + '"]');
        if (!old) continue;
        const custom = picker.querySelector('.instruction-custom input');
        const choices = picker.querySelectorAll('.instruction-choices input');
        old.querySelectorAll('.instruction-choices input').forEach((choice, index) => {
          if (!choice.checked) return;
          if (choices[index]) choices[index].checked = true;
          else {
            custom.value = choice.value;
            picker.querySelector('.instruction-add').click();
          }
        });
        custom.value = old.querySelector('.instruction-custom input').value;
        picker.querySelector('.instruction-choices').dispatchEvent(new Event('change'));
      }
      const id = previous.querySelector('[type="submit"]').dataset.submissionId;
      if (id) form.querySelector('[type="submit"]').dataset.submissionId = id;
      form.querySelector('[data-contract-accept]').checked = previous.querySelector('[data-contract-accept]').checked;
      form.dispatchEvent(new Event('input'));
    },
  };
}
