@Entry
@Component
struct PaseoSessionCard {
  @LocalStorageProp('title') title: string = 'Paseo';
  @LocalStorageProp('detail') detail: string = 'No connected session snapshot';
  build() {
    Column({ space: 8 }) {
      Text(this.title).fontSize(20).fontWeight(FontWeight.Bold)
      Text(this.detail).fontSize(14).maxLines(4)
    }.padding(16).width('100%').height('100%').backgroundColor('#20252e')
      .onClick((): void => { postCardAction(this, { action: 'router', abilityName: 'EntryAbility' }); })
  }
}
